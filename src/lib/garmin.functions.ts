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
import { assertCanManageStudentTraining } from "@/lib/company-permissions.server";
import { TRAINING_PLAN_DISTANCES } from "@/lib/training-plan-access";
import { garminDeps } from "@/lib/garmin-deps.server";
import { GarminApiError } from "@/lib/garmin-api.server";
import {
  GarminEndedError,
  GarminNotAllowedError,
  disconnectGarmin,
  isGarminSyncAllowed,
} from "@/lib/garmin-session.server";
import {
  garminWorkoutInput,
  garminWorkoutKey,
  toGarminWorkout,
  garminWorkoutHash,
  sentElsewhere,
} from "@/lib/garmin-workout";
import { calendarSlots, maySeeDevice } from "@/lib/training-calendar.server";
import { sendGarminWorkoutOnce, type GarminSendStatus } from "@/lib/garmin-workout-send.server";
import {
  createGarminSendStore,
  createGarminStore,
  grantRunDetails,
  replaceGarminConsents,
  revokeGarminConsent,
  setGarminCompanyPermission,
} from "@/lib/garmin-store.server";

// As tabelas garmin_* ainda não estão nos tipos gerados do Supabase.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabaseAdmin as any;

const todayInBrazil = () =>
  new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });

async function getOwnStudent(userId: string) {
  const { data, error } = await supabaseAdmin
    .from("students")
    .select("id, birth_date, company_id")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Response("Erro ao carregar seu cadastro.", { status: 500 });
  return data;
}

/** Assessoria atual do atleta e o que ele permitiu a ela. */
async function getCompanyPermissions(userId: string, companyId: string | null) {
  if (!companyId) return null;
  const [company, authorizations] = await Promise.all([
    supabaseAdmin.from("companies").select("name").eq("id", companyId).maybeSingle(),
    db
      .from("garmin_company_authorizations")
      .select("purpose")
      .eq("user_id", userId)
      .eq("company_id", companyId)
      .is("revoked_at", null),
  ]);
  if (company.error || authorizations.error)
    throw new Response("Erro ao verificar a autorização da assessoria.", { status: 500 });
  const allowed = (authorizations.data as { purpose: string }[]).map((a) => a.purpose);
  return company.data
    ? {
        name: company.data.name,
        workouts: allowed.includes("workouts"),
        data: allowed.includes("data"),
        details: allowed.includes("details"),
      }
    : null;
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
      signer,
      company: await getCompanyPermissions(userId, student.company_id),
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
  purposes: z
    .array(z.enum(GARMIN_OFFERED_PURPOSES))
    .min(1)
    .refine((p) => !p.includes("activity_details") || p.includes("activities")),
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

// ── allowRunDetails ───────────────────────────────────────────────────────────
// Quem já está conectado passa a compartilhar os detalhes, sem reconectar.

export const allowRunDetails = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    startSchema.pick({ accepted: true, guardianName: true }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { userId } = context;
    if (!isGarminEnabledFor(userId, process.env.GARMIN_TEST_USER_IDS))
      throw new Response(GARMIN_UNAVAILABLE_MESSAGE, { status: 403 });
    const student = await getOwnStudent(userId);
    const signer = garminConsentSigner(student?.birth_date ?? null, todayInBrazil());
    if (signer === "unknown")
      throw new Response("Falta a data de nascimento no seu cadastro.", { status: 400 });
    const guardianName = signer === "guardian" ? data.guardianName || null : null;
    if (signer === "guardian" && !guardianName)
      throw new Response("Informe o nome do responsável legal.", { status: 400 });
    try {
      const store = createGarminStore(db);
      if (!(await isGarminSyncAllowed(store, userId, "activities")))
        throw new Response("Autorize receber suas atividades primeiro.", { status: 409 });
      if (await grantRunDetails(db, userId, guardianName))
        await store.audit({
          userId,
          event: "consent_granted",
          source: "athlete",
          purpose: "activity_details",
        });
      return { ok: true as const };
    } catch (e) {
      if (e instanceof Response) throw e;
      console.error("[Garmin] detalhes:", e instanceof Error ? e.message : "erro desconhecido");
      throw new Response("Não foi possível salvar. Tente novamente.", { status: 503 });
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

// ── setCoachPermission ────────────────────────────────────────────────────────
// O atleta permite que a assessoria atual envie treinos ("workouts") ou veja as
// corridas ("data") e os detalhes delas ("details"). Uma não libera a outra.

export const setCoachPermission = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({ permission: z.enum(["workouts", "data", "details"]), allowed: z.boolean() })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { userId } = context;
    const student = await getOwnStudent(userId);
    if (data.allowed && !student?.company_id)
      throw new Response("Você não está vinculado a uma assessoria.", { status: 400 });
    const purpose = (
      { data: "activities", details: "activity_details", workouts: "workouts" } as const
    )[data.permission];
    try {
      if (data.allowed && !(await isGarminSyncAllowed(createGarminStore(db), userId, purpose)))
        throw new Response("Conecte a Garmin com esta autorização marcada primeiro.", {
          status: 409,
        });
      await setGarminCompanyPermission(
        db,
        userId,
        data.permission,
        data.allowed ? student!.company_id : null,
      );
      return { allowed: data.allowed };
    } catch (e) {
      if (e instanceof Response) throw e;
      console.error("[Garmin] assessoria:", e instanceof Error ? e.message : "erro desconhecido");
      throw new Response("Não foi possível salvar. Tente novamente.", { status: 503 });
    }
  });

// ── getGarminRuns ─────────────────────────────────────────────────────────────
// Corridas recebidas, para o atleta ou para a assessoria que ele autorizou.

const RUNS_DAYS = 28;

export const getGarminRuns = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ studentId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { userId } = context;
    const student = await assertCanManageStudentTraining(data.studentId, userId, true);
    const athleteId = student.user_id;
    if (!athleteId || !isGarminEnabledFor(athleteId, process.env.GARMIN_TEST_USER_IDS))
      return { state: "hidden" as const };
    const { data: canView, error: viewError } = await db.rpc("garmin_user_can_view", {
      _viewer: userId,
      _athlete: athleteId,
      _purpose: "activities",
    });
    if (viewError) throw new Response("Erro ao verificar a permissão.", { status: 500 });
    // A assessoria não fica sabendo qual das condições falta.
    if (
      canView !== true ||
      !(await isGarminSyncAllowed(createGarminStore(db), athleteId, "activities"))
    )
      return { state: athleteId === userId ? ("hidden" as const) : ("not_allowed" as const) };

    const since = new Date(Date.now() - RUNS_DAYS * 86_400_000).toISOString().slice(0, 10);
    const device = await maySeeDevice(userId, athleteId);
    const { data: rows, error } = await db
      .from("garmin_activities")
      .select(
        "summary_id, local_date, duration_seconds, distance_meters, avg_heart_rate, is_manual, device_name",
      )
      .eq("user_id", athleteId)
      .eq("counted", true)
      .gte("local_date", since)
      .order("started_at", { ascending: false });
    if (error) throw new Response("Erro ao carregar as corridas.", { status: 500 });
    return {
      state: "ready" as const,
      runs: (
        rows as {
          summary_id: string;
          local_date: string;
          duration_seconds: number;
          distance_meters: number | null;
          avg_heart_rate: number | null;
          is_manual: boolean;
          device_name: string | null;
        }[]
      ).map((r) => ({
        device: device ? r.device_name : null,
        id: r.summary_id,
        date: r.local_date,
        durationSeconds: r.duration_seconds,
        distanceMeters: r.distance_meters === null ? null : Number(r.distance_meters),
        avgHeartRate: r.avg_heart_rate,
        manual: r.is_manual,
      })),
    };
  });

// ── getRecentStudentRuns ──────────────────────────────────────────────────────
// Para o painel do treinador: só alunos da assessoria dele que autorizaram.

export const getRecentStudentRuns = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const since = new Date(Date.now() - 14 * 86_400_000).toISOString().slice(0, 10);
    const { data, error } = await db.rpc("garmin_recent_runs", {
      _viewer: context.userId,
      _since: since,
    });
    if (error) throw new Response("Erro ao carregar as corridas dos alunos.", { status: 500 });
    return (
      data as {
        athlete_id: string;
        student_id: string;
        full_name: string;
        plan_type: (typeof TRAINING_PLAN_DISTANCES)[number] | null;
        summary_id: string;
        local_date: string;
        duration_seconds: number;
        distance_meters: number | null;
        avg_heart_rate: number | null;
        is_manual: boolean;
        device_name?: string | null;
      }[]
    )
      .filter((r) => isGarminEnabledFor(r.athlete_id, process.env.GARMIN_TEST_USER_IDS))
      .map((r) => ({
        device: r.device_name ?? null,
        id: r.summary_id,
        studentId: r.student_id,
        studentName: r.full_name,
        planType: r.plan_type,
        date: r.local_date,
        durationSeconds: r.duration_seconds,
        distanceMeters: r.distance_meters === null ? null : Number(r.distance_meters),
        avgHeartRate: r.avg_heart_rate,
        manual: r.is_manual,
      }));
  });

// ── getGarminSendInfo ─────────────────────────────────────────────────────────
// Para o botão de envio na planilha, do atleta ou da assessoria.

async function canSendTo(senderId: string, athleteId: string): Promise<boolean> {
  const { data, error } = await db.rpc("garmin_user_can_send", {
    _sender: senderId,
    _athlete: athleteId,
  });
  if (error) throw new Response("Erro ao verificar a permissão de envio.", { status: 500 });
  return data === true;
}

export const getGarminSendInfo = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ studentId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { userId } = context;
    const student = await assertCanManageStudentTraining(data.studentId, userId, true);
    const athleteId = student.user_id;
    if (!athleteId || !isGarminEnabledFor(athleteId, process.env.GARMIN_TEST_USER_IDS))
      return { state: "hidden" as const };
    const self = athleteId === userId;
    // A assessoria não fica sabendo qual das condições falta.
    if (
      !(await canSendTo(userId, athleteId)) ||
      !(await isGarminSyncAllowed(createGarminStore(db), athleteId, "workouts"))
    )
      return self ? { state: "hidden" as const } : { state: "not_ready" as const };

    const { data: sends, error } = await db
      .from("garmin_workout_sends")
      .select("workout_date, workout_key, content_hash, status")
      .eq("user_id", athleteId)
      .gte("workout_date", todayInBrazil());
    if (error) throw new Response("Erro ao carregar os envios.", { status: 500 });
    return {
      state: "ready" as const,
      self,
      calendar: await calendarSlots(athleteId, todayInBrazil()),
      sends: (
        sends as {
          workout_date: string;
          workout_key: string;
          content_hash: string;
          status: GarminSendStatus;
        }[]
      ).map((s) => ({
        date: s.workout_date,
        key: s.workout_key,
        hash: s.content_hash,
        status: s.status,
      })),
    };
  });

// ── sendWorkoutToGarmin ───────────────────────────────────────────────────────
// O atleta, ou a assessoria que ele autorizou, envia um treino da planilha.

const sendSchema = z.object({
  studentId: z.string().uuid(),
  date: z.string().date(),
  distance: z.enum(TRAINING_PLAN_DISTANCES),
  workout: garminWorkoutInput,
  /** Repete mesmo já enviado; o novo substitui o antigo. */
  force: z.boolean().default(false),
});

export const sendWorkoutToGarmin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => sendSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { userId } = context;
    const student = await assertCanManageStudentTraining(data.studentId, userId, true);
    const athleteId = student.user_id;
    if (!athleteId || !isGarminEnabledFor(athleteId, process.env.GARMIN_TEST_USER_IDS))
      throw new Response(GARMIN_UNAVAILABLE_MESSAGE, { status: 403 });
    const self = athleteId === userId;
    if (!(await canSendTo(userId, athleteId)))
      throw new Response(ATHLETE_NOT_READY, { status: 403 });
    if (data.date < todayInBrazil())
      throw new Response("Escolha a data de hoje ou uma data futura.", { status: 400 });

    const sends = createGarminSendStore(db);
    const send = {
      userId: athleteId,
      date: data.date,
      key: garminWorkoutKey(data.distance, data.workout.code),
    };
    let workout: ReturnType<typeof toGarminWorkout>;
    try {
      workout = toGarminWorkout(data.workout);
    } catch {
      throw new Response("Este treino não tem etapas para enviar ao Garmin.", { status: 400 });
    }
    // Já enviado por aqui, atualizar continua valendo; o primeiro envio não pode repetir.
    const before = await sends.find(send);
    if (
      (!before || before.status === "failed") &&
      sentElsewhere(
        { ...send, hash: garminWorkoutHash(workout) },
        await calendarSlots(athleteId, data.date),
      )
    )
      throw new Response(
        "Este treino já está no Garmin, enviado pelo calendário. Para não repetir no relógio, atualize por lá.",
        { status: 409 },
      );

    let result;
    try {
      result = await sendGarminWorkoutOnce(
        { ...(await garminDeps()), sends },
        { ...send, sentBy: userId, force: data.force },
        workout,
      );
    } catch (e) {
      console.error("[Garmin] envio:", e instanceof Error ? e.message : "erro desconhecido");
      if (e instanceof GarminNotAllowedError || e instanceof GarminEndedError)
        throw new Response(
          self
            ? "Confira em Minha conta se a Garmin está conectada e com o envio de treinos autorizado."
            : ATHLETE_NOT_READY,
          { status: 409 },
        );
      if (e instanceof GarminApiError && e.status === null)
        throw new Response(SEND_UNCONFIRMED, { status: 502 });
      throw new Response("A Garmin não aceitou o treino. Tente novamente mais tarde.", {
        status: 502,
      });
    }
    if (result === "unconfirmed") throw new Response(SEND_UNCONFIRMED, { status: 409 });
    if (result === "busy")
      throw new Response("Este treino já está sendo enviado. Aguarde um pouco.", { status: 409 });
    return { result };
  });

const ATHLETE_NOT_READY =
  "O atleta precisa conectar a Garmin e autorizar a assessoria em Minha conta.";
// O treino pode ter chegado: repetir às cegas duplicaria.
const SEND_UNCONFIRMED =
  "A Garmin não confirmou um dos treinos. Veja no Garmin Connect se ele chegou; se não, use “Enviar de novo”.";
