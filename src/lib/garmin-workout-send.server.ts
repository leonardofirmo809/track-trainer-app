// Envia um treino: cria na conta do atleta e coloca na data do calendário.
import {
  GarminApiError,
  createGarminWorkout,
  deleteGarminWorkout,
  listGarminSchedules,
  rescheduleGarminWorkout,
  scheduleGarminWorkout,
} from "./garmin-api.server.ts";
import { withGarminSync, type GarminSessionDeps } from "./garmin-session.server.ts";
import { garminWorkoutHash, type GarminWorkout } from "./garmin-workout.ts";
import type { GarminDayChange } from "./plan-moves.ts";

export type GarminSendStatus = "sending" | "sent" | "unconfirmed" | "failed";
export type GarminSendKey = { userId: string; date: string; key: string };

export type GarminSentWorkout = { date: string; key: string; workoutId: number };

export type GarminSendStore = {
  /** Atômico: um único chamador por vez recebe claimed = true. */
  claim(
    send: GarminSendKey & { hash: string; sentBy: string; force: boolean },
  ): Promise<{ claimed: boolean; status: GarminSendStatus; previousId: number | null }>;
  finish(
    send: GarminSendKey,
    result: { status: "sent"; workoutId: number } | { status: "unconfirmed" | "failed" },
  ): Promise<void>;
  find(send: GarminSendKey): Promise<{ status: GarminSendStatus; workoutId: number | null } | null>;
  /** Falha se já houver um envio do mesmo treino na data nova. */
  move(send: GarminSendKey, date: string): Promise<void>;
  remove(send: GarminSendKey): Promise<void>;
  /** Treinos enviados de uma data em diante. */
  listSent(userId: string, since: string): Promise<GarminSentWorkout[]>;
  /** Atletas com treinos enviados de uma data em diante, sempre na mesma ordem. */
  listAthletes(since: string): Promise<string[]>;
};

// Duas passagens pela porta de sincronização, de propósito: se o token for
// recusado ao agendar, só o agendamento se repete e o treino não é duplicado.
export async function sendGarminWorkout(
  deps: GarminSessionDeps,
  userId: string,
  workout: GarminWorkout,
  date: string,
): Promise<number> {
  const { workoutId, intact } = await withGarminSync(deps, userId, "workouts", (access) =>
    createGarminWorkout(deps.fetch, access, workout),
  );
  try {
    // Um treino com outra estrutura não pode chegar ao relógio como se fosse o prescrito.
    if (!intact) throw new GarminApiError("estrutura do treino", 200);
    await withGarminSync(deps, userId, "workouts", (access) =>
      scheduleGarminWorkout(deps.fetch, access, workoutId, date),
    );
  } catch (e) {
    // Sem data o treino ficaria solto na conta; o erro original é o que importa.
    await removeWorkout(deps, userId, workoutId);
    throw e;
  }
  return workoutId;
}

async function removeWorkout(deps: GarminSessionDeps, userId: string, workoutId: number) {
  await withGarminSync(deps, userId, "workouts", (access) =>
    deleteGarminWorkout(deps.fetch, access, workoutId),
  ).catch(() => console.error("[Garmin] envio: treino antigo ou sem data não foi removido."));
}

/**
 * Envia uma única vez por atleta, data e treino. Se o conteúdo mudou (ou com
 * `force`), o novo substitui o antigo na Garmin.
 */
export async function sendGarminWorkoutOnce(
  deps: GarminSessionDeps & { sends: GarminSendStore },
  send: GarminSendKey & { sentBy: string; force: boolean },
  workout: GarminWorkout,
): Promise<"sent" | "already" | "busy" | "unconfirmed"> {
  const claim = await deps.sends.claim({ ...send, hash: garminWorkoutHash(workout) });
  if (!claim.claimed)
    return claim.status === "sent"
      ? "already"
      : claim.status === "unconfirmed"
        ? "unconfirmed"
        : "busy";
  let workoutId: number;
  try {
    workoutId = await sendGarminWorkout(deps, send.userId, workout, send.date);
  } catch (e) {
    const unsure = e instanceof GarminApiError && e.status === null;
    await deps.sends.finish(send, { status: unsure ? "unconfirmed" : "failed" });
    throw e;
  }
  await deps.sends.finish(send, { status: "sent", workoutId });
  if (claim.previousId !== null) await removeWorkout(deps, send.userId, claim.previousId);
  return "sent";
}

/**
 * none = não estava na Garmin; moved = mudou de dia; resend = saiu de lá e precisa
 * ser enviado de novo; kept = pode ter ficado na data antiga.
 */
export type GarminMoveResult = "none" | "moved" | "resend" | "kept";

/** Leva para outro dia um treino já enviado, sem deixar cópia na data antiga. */
export async function moveSentGarminWorkout(
  deps: GarminSessionDeps & { sends: GarminSendStore },
  send: GarminSendKey,
  newDate: string,
): Promise<GarminMoveResult> {
  const sent = await deps.sends.find(send);
  if (!sent || sent.status === "failed") return "none";
  const { workoutId } = sent;
  if (sent.status !== "sent" || workoutId === null) return "kept";
  try {
    await withGarminSync(deps, send.userId, "workouts", (access) =>
      rescheduleGarminWorkout(deps.fetch, access, workoutId, send.date, newDate),
    );
    await deps.sends.move(send, newDate);
    return "moved";
  } catch (e) {
    console.error("[Garmin] mudança de dia:", e instanceof Error ? e.message : "erro");
  }
  try {
    await withGarminSync(deps, send.userId, "workouts", (access) =>
      deleteGarminWorkout(deps.fetch, access, workoutId),
    );
    await deps.sends.remove(send);
    return "resend";
  } catch {
    return "kept";
  }
}

/**
 * Treinos enviados que o atleta mudou de dia no Garmin Connect. Sumiu do
 * calendário, ou ainda está na data enviada: não é mudança.
 */
export async function readGarminDays(
  deps: GarminSessionDeps & { sends: GarminSendStore },
  userId: string,
  today: string,
): Promise<GarminDayChange[]> {
  const sent = await deps.sends.listSent(userId, today);
  if (sent.length === 0) return [];
  const last = sent.reduce((max, s) => (s.date > max ? s.date : max), today);
  const schedules = await withGarminSync(deps, userId, "workouts", (access) =>
    listGarminSchedules(deps.fetch, access, today, last),
  );
  return sent.flatMap((s) => {
    const dates = schedules.filter((g) => g.workoutId === s.workoutId).map((g) => g.date);
    return dates.length === 1 && dates[0] !== s.date
      ? [{ date: s.date, key: s.key, newDate: dates[0] }]
      : [];
  });
}
