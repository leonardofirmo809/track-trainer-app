// Acesso e sincronização Garmin do calendário. Usa a integração existente sem mudá-la:
// cada treino do calendário é enviado com uma chave própria, "cal:<id>".
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  assertCanManageStudentTraining,
  canCustomizeStudentTraining,
  canEditStudentPlan,
} from "@/lib/company-permissions.server";
import { GarminApiError, deleteGarminWorkout } from "@/lib/garmin-api.server";
import { garminDeps } from "@/lib/garmin-deps.server";
import { isGarminEnabledFor } from "@/lib/garmin-feature";
import {
  GarminEndedError,
  GarminNotAllowedError,
  isGarminSyncAllowed,
  withGarminSync,
} from "@/lib/garmin-session.server";
import { createGarminSendStore, createGarminStore } from "@/lib/garmin-store.server";
import {
  garminInputFrom,
  garminWorkoutHash,
  garminWorkoutInput,
  planKeyOfSource,
  sentElsewhere,
  toGarminWorkout,
  type GarminSlot,
} from "@/lib/garmin-workout";
import {
  moveSentGarminWorkout,
  recordGarminAttempt,
  sendGarminWorkoutOnce,
  type GarminSendStatus,
} from "@/lib/garmin-workout-send.server";
import { getPlanTest } from "@/lib/plan-test.server";
import type { CalendarWorkout } from "@/lib/training-calendar";

// As tabelas calendar_* e garmin_* ainda não estão nos tipos gerados do Supabase.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const calendarDb = supabaseAdmin as unknown as SupabaseClient<any, any, any>;

export type CalendarStudent = Awaited<ReturnType<typeof assertCanManageStudentTraining>>;

/**
 * full = treinador, assessoria ou corredor sem treinador; advance = aluno com
 * treinador, que só adianta e marca como feito. Lança 403/404 para os demais.
 */
export async function calendarAccess(studentId: string, userId: string) {
  const student = await assertCanManageStudentTraining(studentId, userId, true);
  const staff = await canCustomizeStudentTraining(studentId, userId);
  const self = student.user_id === userId;
  const full = staff || (self && (await canEditStudentPlan(student, userId)));
  return { student, self, staff, mode: full ? ("full" as const) : ("advance" as const) };
}

type Zones = Parameters<typeof garminInputFrom>[1];

export async function calendarPaces(student: CalendarStudent) {
  const test = await getPlanTest(student);
  const zones = (test?.metadata as { zones?: Zones } | null | undefined)?.zones ?? null;
  return { zones, ftp: test?.pace_seconds_per_km ?? 0 };
}

const garminOf = (workout: CalendarWorkout, zones: Zones) =>
  toGarminWorkout(garminWorkoutInput.parse(garminInputFrom(workout, zones)));

const keyOf = (id: string) => `cal:${id}`;
type SendRow = {
  workout_date: string;
  workout_key: string;
  content_hash: string;
  status: GarminSendStatus;
  garmin_workout_id: number | null;
};

async function sendRows(athleteId: string, id?: string): Promise<SendRow[]> {
  const query = calendarDb
    .from("garmin_workout_sends")
    .select("workout_date, workout_key, content_hash, status, garmin_workout_id")
    .eq("user_id", athleteId);
  const { data, error } = await (id
    ? query.eq("workout_key", keyOf(id))
    : query.like("workout_key", "cal:%"));
  if (error) throw new Response("Erro ao carregar os envios ao Garmin.", { status: 500 });
  return data as SendRow[];
}

/** Treino de planilha que deu origem a cada treino do calendário. */
async function planKeys(ids: string[]): Promise<Map<string, string | null>> {
  if (ids.length === 0) return new Map();
  const { data, error } = await calendarDb
    .from("calendar_workouts")
    .select("id, source")
    .in("id", ids);
  if (error) throw new Response("Erro ao conferir os treinos já enviados.", { status: 500 });
  return new Map(
    (data as { id: string; source: string | null }[]).map((r) => [r.id, planKeyOfSource(r.source)]),
  );
}

/** Enviados pela planilha e ainda valendo. */
async function planSlots(athleteId: string, since: string): Promise<GarminSlot[]> {
  const { data, error } = await calendarDb
    .from("garmin_workout_sends")
    .select("workout_date, workout_key, content_hash")
    .eq("user_id", athleteId)
    .gte("workout_date", since)
    .neq("status", "failed")
    .not("workout_key", "like", "cal:%");
  if (error) throw new Response("Erro ao carregar os envios ao Garmin.", { status: 500 });
  return (data as Pick<SendRow, "workout_date" | "workout_key" | "content_hash">[]).map((r) => ({
    date: r.workout_date,
    key: r.workout_key,
    hash: r.content_hash,
  }));
}

/** Enviados pelo calendário, para a planilha não repetir. */
export async function calendarSlots(athleteId: string, since: string): Promise<GarminSlot[]> {
  const rows = (await sendRows(athleteId)).filter(
    (r) => r.status !== "failed" && r.workout_date >= since,
  );
  const keys = await planKeys(rows.map((r) => r.workout_key.slice(4)));
  return rows.map((r) => ({
    date: r.workout_date,
    key: keys.get(r.workout_key.slice(4)) ?? null,
    hash: r.content_hash,
  }));
}

const hashOf = (workout: CalendarWorkout, zones: Zones) => {
  try {
    return garminWorkoutHash(garminOf(workout, zones));
  } catch {
    return ""; // sem etapas: só a origem serve para comparar
  }
};

/** O modelo do relógio faz parte dos detalhes: a assessoria precisa dessa permissão. */
export async function maySeeDevice(viewer: string, athleteId: string): Promise<boolean> {
  if (viewer === athleteId) return true;
  const { data, error } = await calendarDb.rpc("garmin_user_can_view", {
    _viewer: viewer,
    _athlete: athleteId,
    _purpose: "activity_details",
  });
  if (error) throw new Response("Erro ao verificar a permissão.", { status: 500 });
  return data === true;
}

/** Só quem o atleta autorizou, e com a conexão ativa. */
export async function canSyncGarmin(student: CalendarStudent, userId: string): Promise<boolean> {
  const athleteId = student.user_id;
  if (!athleteId || !isGarminEnabledFor(athleteId, process.env.GARMIN_TEST_USER_IDS)) return false;
  const { data, error } = await calendarDb.rpc("garmin_user_can_send", {
    _sender: userId,
    _athlete: athleteId,
  });
  if (error) throw new Response("Erro ao verificar a permissão de envio.", { status: 500 });
  return data === true && isGarminSyncAllowed(createGarminStore(calendarDb), athleteId, "workouts");
}

/**
 * sent = igual ao calendário; changed = mudou depois do envio; moved = ainda está
 * em outra data na Garmin; unconfirmed = a Garmin não respondeu; plan = já foi
 * enviado pela planilha.
 */
export type CalendarGarminStatus = "none" | "plan" | "sent" | "changed" | "moved" | "unconfirmed";

export async function garminStatuses(
  athleteId: string,
  entries: { id: string; date: string; workout: CalendarWorkout }[],
  zones: Zones,
): Promise<Record<string, CalendarGarminStatus>> {
  if (entries.length === 0) return {};
  const first = entries.reduce((min, e) => (e.date < min ? e.date : min), entries[0].date);
  const [allRows, plan] = await Promise.all([sendRows(athleteId), planSlots(athleteId, first)]);
  const rows = allRows.filter((r) => r.status !== "failed");
  const keys = plan.length ? await planKeys(entries.map((e) => e.id)) : new Map();
  const statusOf = (e: (typeof entries)[number]): CalendarGarminStatus => {
    const mine = rows.filter((r) => r.workout_key === keyOf(e.id));
    if (mine.some((r) => r.workout_date !== e.date)) return "moved";
    if (mine.length === 0)
      return plan.length > 0 &&
        sentElsewhere(
          { date: e.date, key: keys.get(e.id) ?? null, hash: hashOf(e.workout, zones) },
          plan,
        )
        ? "plan"
        : "none";
    if (mine[0].status !== "sent") return "unconfirmed";
    try {
      return mine[0].content_hash === garminWorkoutHash(garminOf(e.workout, zones))
        ? "sent"
        : "changed";
    } catch {
      return "changed";
    }
  };
  return Object.fromEntries(entries.map((e) => [e.id, statusOf(e)]));
}

const sendDeps = async () => ({
  ...(await garminDeps()),
  sends: createGarminSendStore(calendarDb),
});

const log = (what: string, e: unknown) =>
  console.error(`[Calendário] ${what}:`, e instanceof Error ? e.message : "erro desconhecido");

/** none = não estava na Garmin; synced = igual ao calendário; failed = precisa tentar de novo. */
export type CalendarSync = "none" | "synced" | "failed";

type Synced = { id: string; date: string; workout: CalendarWorkout };

/** Tira do dia antigo as cópias deste treino. false = alguma ficou lá. */
async function bringToDate(athleteId: string, entry: Synced): Promise<boolean> {
  const deps = await sendDeps();
  let ok = true;
  for (const row of await sendRows(athleteId, entry.id)) {
    if (row.workout_date === entry.date) continue;
    const send = { userId: athleteId, date: row.workout_date, key: row.workout_key };
    const result = await moveSentGarminWorkout(deps, send, entry.date);
    if (result === "none") await deps.sends.remove(send);
    if (result === "kept") ok = false;
  }
  return ok;
}

/** Depois de mudar de dia no calendário: leva junto o que já estava na Garmin. */
export async function syncMovedWorkout(
  student: CalendarStudent,
  userId: string,
  entry: Synced,
): Promise<CalendarSync> {
  const athleteId = student.user_id;
  if (!athleteId) return "none";
  try {
    const before = (await sendRows(athleteId, entry.id)).filter((r) => r.status !== "failed");
    if (before.length === 0) return "none";
    if (!(await canSyncGarmin(student, userId))) return "failed";
    if (!(await bringToDate(athleteId, entry))) return "failed";
    // A Garmin não aceitou mudar a data e o treino antigo foi apagado: vai de novo.
    if ((await sendRows(athleteId, entry.id)).length === 0)
      await sendToGarmin(student, userId, entry, false);
    return "synced";
  } catch (e) {
    log("mudança de dia", e);
    return "failed";
  }
}

/** Envia ou atualiza um treino. Lança Response com o motivo quando não dá. */
export async function sendToGarmin(
  student: CalendarStudent,
  userId: string,
  entry: Synced,
  force: boolean,
) {
  const athleteId = student.user_id;
  if (!athleteId || !(await canSyncGarmin(student, userId)))
    throw new Response("O atleta precisa conectar a Garmin e autorizar o envio em Minha conta.", {
      status: 409,
    });
  if (!(await bringToDate(athleteId, entry)))
    throw new Response("O treino ainda está na data antiga na Garmin. Tente de novo mais tarde.", {
      status: 502,
    });
  const { zones } = await calendarPaces(student);
  // Já enviado por aqui, atualizar continua valendo; o primeiro envio não pode repetir.
  if ((await sendRows(athleteId, entry.id)).every((r) => r.status === "failed")) {
    const [plan, keys] = await Promise.all([
      planSlots(athleteId, entry.date),
      planKeys([entry.id]),
    ]);
    const mine = {
      date: entry.date,
      key: keys.get(entry.id) ?? null,
      hash: hashOf(entry.workout, zones),
    };
    if (sentElsewhere(mine, plan))
      throw new Response(
        "Este treino já está no Garmin, enviado pela planilha. Para não repetir no relógio, atualize por lá.",
        { status: 409 },
      );
  }
  const unconfirmed =
    "A Garmin não confirmou o treino. Veja no Garmin Connect se ele chegou antes de enviar de novo.";
  let result;
  try {
    result = await sendGarminWorkoutOnce(
      await sendDeps(),
      { userId: athleteId, date: entry.date, key: keyOf(entry.id), sentBy: userId, force },
      garminOf(entry.workout, zones),
    );
  } catch (e) {
    log("envio", e);
    if (e instanceof GarminApiError && e.status === null)
      throw new Response(unconfirmed, { status: 502 });
    throw new Response("A Garmin não aceitou o treino. Tente novamente mais tarde.", {
      status: 502,
    });
  }
  if (result === "unconfirmed") throw new Response(unconfirmed, { status: 409 });
  if (result === "busy")
    throw new Response("Este treino já está sendo enviado. Aguarde um pouco.", { status: 409 });
}

/**
 * Antes de excluir do calendário um treino de hoje em diante. false = pode ter
 * ficado na Garmin e não há mais como tirar por aqui (sem autorização).
 */
export async function removeFromGarmin(
  student: CalendarStudent,
  userId: string,
  id: string,
  today: string,
): Promise<boolean> {
  const athleteId = student.user_id;
  if (!athleteId) return true;
  const rows = (await sendRows(athleteId, id)).filter(
    (r) => r.status !== "failed" && r.workout_date >= today,
  );
  if (rows.length === 0) return true;
  if (!(await canSyncGarmin(student, userId))) return false;
  const deps = await sendDeps();
  let clean = true;
  for (const row of rows) {
    const workoutId = row.garmin_workout_id;
    if (workoutId === null) {
      clean = false;
      continue;
    }
    const send = { userId: athleteId, date: row.workout_date, key: row.workout_key };
    const startedAt = Date.now();
    try {
      await withGarminSync(deps, athleteId, "workouts", (access) =>
        deleteGarminWorkout(deps.fetch, access, workoutId),
      );
    } catch (e) {
      // 404: o atleta já tinha apagado lá.
      const gone = e instanceof GarminApiError && e.status === 404;
      if (!gone) await recordGarminAttempt(deps, send, "remove", startedAt, { error: e });
      if (e instanceof GarminNotAllowedError || e instanceof GarminEndedError) return false;
      if (!gone) {
        log("exclusão", e);
        throw new Response(
          "Não foi possível tirar o treino da Garmin. Ele continua no calendário; tente de novo.",
          { status: 502 },
        );
      }
    }
    await recordGarminAttempt(deps, send, "remove", startedAt);
    await deps.sends.remove(send);
  }
  return clean;
}
