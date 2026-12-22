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
import { createGarminStore, replaceGarminConsents } from "@/lib/garmin-store.server";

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
    // Antes de qualquer consulta: a migration pode ainda não estar aplicada.
    if (!isGarminEnabledFor(userId, process.env.GARMIN_TEST_USER_IDS))
      return { available: false as const };
    const student = await getOwnStudent(userId);
    if (!student) return { available: false as const };

    const [connection, consents] = await Promise.all([
      db
        .from("garmin_connections")
        .select("status, permissions, connected_at")
        .eq("user_id", userId)
        .maybeSingle(),
      db.from("garmin_consents").select("purpose, revoked_at").eq("user_id", userId),
    ]);
    if (connection.error || consents.error)
      throw new Response("Erro ao verificar a conexão com a Garmin.", { status: 500 });

    const signer = garminConsentSigner(student.birth_date, todayInBrazil());
    const row = connection.data;
    if (!row || row.status === "disconnected")
      return { available: true as const, connected: false as const, signer };
    return {
      available: true as const,
      connected: true as const,
      connectedAt: row.connected_at as string,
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
      const { url, browserToken } = await startGarminOAuth(
        { config, store: createGarminStore(db) },
        userId,
      );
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
