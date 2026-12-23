import { createServerFn } from "@tanstack/react-start";
import { setCookie } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  GARMIN_OFFERED_PURPOSES,
  allowedGarminPurposes,
  garminConsentSigner,
} from "@/lib/garmin-consent";
import {
  GARMIN_BROWSER_COOKIE,
  GARMIN_CALLBACK_PATH,
  GARMIN_UNAVAILABLE_MESSAGE,
  isGarminEnabledFor,
} from "@/lib/garmin-feature";
import { loadGarminConfig, startGarminOAuth } from "@/lib/garmin-oauth.server";
import { garminDeps } from "@/lib/garmin-deps.server";
import { GarminApiError } from "@/lib/garmin-api.server";
import {
  GarminEndedError,
  GarminNotAllowedError,
  disconnectGarmin,
} from "@/lib/garmin-session.server";
import { garminWorkoutInput, toGarminWorkout } from "@/lib/garmin-workout";
import { sendGarminWorkout } from "@/lib/garmin-workout-send.server";
import {
  createGarminStore,
  replaceGarminConsents,
  revokeGarminConsent,
} from "@/lib/garmin-store.server";

// As tabelas garmin_* ainda não estão nos tipos gerados do Supabase.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabaseAdmin as any;

const todayInBrazil = () =>
  new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });

async function getOwnStudent(userId: string) {
  const { data, error } = await supabaseAdmin
    .from("students")
    .select("id, birth_date")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Response("Erro ao carregar seu cadastro.", { status: 500 });
  return data;
}

// ── getGarminStatus ───────────────────────────────────────────────────────────
// Só metadados: tokens e o id da conta Garmin nunca saem do servidor.

export const getGarminStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { userId } = context;
    const enabled = isGarminEnabledFor(userId, process.env.GARMIN_TEST_USER_IDS);
    // Desligada e sem credenciais: nem consulta, a migration pode não existir.
    if (!enabled && !process.env.GARMIN_CLIENT_ID) return { available: false as const };
    const student = await getOwnStudent(userId);
    if (!student) return { available: false as const };

    const [connection, consents] = await Promise.all([
      db
        .from("garmin_connections")
        .select("status, permissions, connected_at, disconnect_requested_at, disconnect_reason")
        .eq("user_id", userId)
        .maybeSingle(),
      db.from("garmin_consents").select("purpose, revoked_at").eq("user_id", userId),
    ]);
    // Quem já está conectado continua vendo o cartão, para poder sair.
    const live = connection.data && connection.data.status !== "disconnected";
    if (!enabled && !live) return { available: false as const };
    if (connection.error || consents.error)
      throw new Response("Erro ao verificar a conexão com a Garmin.", { status: 500 });

    const signer = garminConsentSigner(student.birth_date, todayInBrazil());
    const row = connection.data;
    if (!live)
      return {
        available: true as const,
        connected: false as const,
        signer,
        // Encerrada sem o atleta pedir por aqui: a tela explica o que houve.
        endedByGarmin: !!row && row.disconnect_reason !== "athlete",
      };
    return {
      available: true as const,
      connected: true as const,
      studentId: student.id,
      connectedAt: row.connected_at as string,
      state: (row.disconnect_requested_at ? "leaving" : row.status) as
        | "connected"
        | "suspended"
        | "leaving",
      activePurposes: allowedGarminPurposes({
        connectionStatus: row.status,
        permissions: row.permissions,
        consents: consents.data.map(
          (c: {
            purpose: (typeof GARMIN_OFFERED_PURPOSES)[number];
            revoked_at: string | null;
          }) => ({
            purpose: c.purpose,
            revokedAt: c.revoked_at,
          }),
        ),
      }),
    };
  });

// ── startGarminConnection ─────────────────────────────────────────────────────
// Registra o consentimento e devolve a URL de autorização da Garmin.

const startSchema = z.object({
  purposes: z.array(z.enum(GARMIN_OFFERED_PURPOSES)).min(1),
  accepted: z.literal(true),
  birthDate: z.string().max(10).optional(),
  guardianName: z.string().trim().max(120).optional(),
});

export const startGarminConnection = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => startSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { userId } = context;
    if (!isGarminEnabledFor(userId, process.env.GARMIN_TEST_USER_IDS))
      throw new Response(GARMIN_UNAVAILABLE_MESSAGE, { status: 403 });

    const student = await getOwnStudent(userId);
    if (!student) throw new Response("A conexão é só para atletas.", { status: 403 });

    // A data já cadastrada prevalece: o atleta não a troca por aqui.
    const birthDate = student.birth_date ?? data.birthDate ?? null;
    const signer = garminConsentSigner(birthDate, todayInBrazil());
    if (signer === "unknown")
      throw new Response("Informe uma data de nascimento válida.", { status: 400 });
    const guardianName = signer === "guardian" ? data.guardianName || null : null;
    if (signer === "guardian" && !guardianName)
      throw new Response("Informe o nome do responsável legal.", { status: 400 });

    const { data: current, error: currentError } = await db
      .from("garmin_connections")
      .select("status")
      .eq("user_id", userId)
      .maybeSingle();
    if (currentError) throw new Response("Erro ao iniciar a conexão.", { status: 500 });
    if (current && current.status !== "disconnected")
      throw new Response("Sua conta já está conectada à Garmin.", { status: 409 });

    try {
      const config = await loadGarminConfig(process.env);
      if (!student.birth_date) {
        const { error } = await supabaseAdmin
          .from("students")
          .update({ birth_date: birthDate })
          .eq("id", student.id)
          .is("birth_date", null);
        if (error) throw new Error("Garmin: falha ao gravar a data de nascimento.");
      }
      await replaceGarminConsents(db, {
        userId,
        purposes: [...new Set(data.purposes)],
        guardianName,
      });
      const store = createGarminStore(db);
      for (const purpose of new Set(data.purposes))
        await store.audit({ userId, event: "consent_granted", source: "athlete", purpose });
      const { url, browserToken } = await startGarminOAuth({ config, store }, userId);
      setCookie(GARMIN_BROWSER_COOKIE, browserToken, {
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        path: GARMIN_CALLBACK_PATH,
        maxAge: 600,
      });
      return { url };
    } catch (e) {
      console.error("[Garmin] início:", e instanceof Error ? e.message : "erro desconhecido");
      throw new Response("Não foi possível iniciar a conexão com a Garmin.", { status: 503 });
    }
  });

// ── disconnectGarminAccount ───────────────────────────────────────────────────
// Sem checar a chave geral: sair precisa funcionar sempre.

export const disconnectGarminAccount = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    try {
      return { result: await disconnectGarmin(await garminDeps(), context.userId) };
    } catch (e) {
      console.error("[Garmin] desconexão:", e instanceof Error ? e.message : "erro desconhecido");
      throw new Response("Não foi possível desconectar a Garmin. Tente novamente.", {
        status: 503,
      });
    }
  });

// ── revokeGarminPurpose ───────────────────────────────────────────────────────
// Retira uma finalidade. Sem nenhuma restante, não há por que manter os tokens:
// desconecta também na Garmin.

export const revokeGarminPurpose = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ purpose: z.enum(GARMIN_OFFERED_PURPOSES) }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { userId } = context;
    try {
      const left = await revokeGarminConsent(db, userId, data.purpose);
      const deps = await garminDeps();
      await deps.store.audit({
        userId,
        event: "consent_revoked",
        source: "athlete",
        purpose: data.purpose,
      });
      return { result: left > 0 ? ("revoked" as const) : await disconnectGarmin(deps, userId) };
    } catch (e) {
      console.error("[Garmin] revogação:", e instanceof Error ? e.message : "erro desconhecido");
      throw new Response("Não foi possível revogar a autorização. Tente novamente.", {
        status: 503,
      });
    }
  });

// ── sendWorkoutToGarmin ───────────────────────────────────────────────────────
// O atleta envia um treino da própria planilha para a própria conta Garmin.

const sendSchema = z.object({
  studentId: z.string().uuid(),
  date: z.string().date(),
  workout: garminWorkoutInput,
});

export const sendWorkoutToGarmin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => sendSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { userId } = context;
    if (!isGarminEnabledFor(userId, process.env.GARMIN_TEST_USER_IDS))
      throw new Response(GARMIN_UNAVAILABLE_MESSAGE, { status: 403 });
    // Treinador não envia por aqui: falta a autorização do atleta à assessoria.
    const student = await getOwnStudent(userId);
    if (student?.id !== data.studentId)
      throw new Response("Só o próprio atleta pode enviar treinos para o Garmin.", { status: 403 });
    if (data.date < todayInBrazil())
      throw new Response("Escolha a data de hoje ou uma data futura.", { status: 400 });

    try {
      await sendGarminWorkout(await garminDeps(), userId, toGarminWorkout(data.workout), data.date);
      return { sent: true as const };
    } catch (e) {
      console.error("[Garmin] envio:", e instanceof Error ? e.message : "erro desconhecido");
      if (e instanceof GarminNotAllowedError)
        throw new Response("Autorize o envio de treinos em Minha conta para continuar.", {
          status: 403,
        });
      if (e instanceof GarminEndedError)
        throw new Response("Sua conexão com a Garmin terminou. Conecte de novo em Minha conta.", {
          status: 409,
        });
      // Sem resposta: o treino pode ter chegado. Reenviar às cegas duplicaria.
      if (e instanceof GarminApiError && e.status === null)
        throw new Response(
          "A Garmin não confirmou o envio. Veja no Garmin Connect se o treino chegou antes de tentar de novo.",
          { status: 502 },
        );
      throw new Response("A Garmin não aceitou o treino. Tente novamente mais tarde.", {
        status: 502,
      });
    }
  });
