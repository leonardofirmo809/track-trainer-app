// Chamadas à Garmin. Fonte: guia público "OAuth2.0 PKCE Specification"
// (developerportal.garmin.com). O guia não define códigos de erro; por isso só
// o "invalid_grant" padrão do OAuth (RFC 6749) é lido como token recusado.
import type { GarminKeyring } from "./garmin-crypto.server.ts";
import { sameGarminStructure, type GarminWorkout } from "./garmin-workout.ts";

const TOKEN_URL = "https://connectapi.garmin.com/di-oauth2-service/oauth/token";
const USER_URL = "https://apis.garmin.com/wellness-api/rest/user";
export const GARMIN_TIMEOUT_MS = 10_000;

export type GarminConfig = { clientId: string; clientSecret: string; ring: GarminKeyring };
export type GarminFetch = (url: string, init: RequestInit) => Promise<Response>;

export type GarminTokens = {
  access: string;
  refresh: string;
  accessExpiresAt: string;
  refreshExpiresAt: string | null;
};

/** Cita só a etapa e o status: o corpo da resposta pode conter tokens. */
export class GarminApiError extends Error {
  readonly step: string;
  readonly status: number | null;
  readonly invalidGrant: boolean;
  constructor(step: string, status: number | null, invalidGrant = false) {
    super(
      status === null
        ? `Garmin: sem resposta válida em ${step}.`
        : `Garmin: ${step} respondeu ${status}.`,
    );
    this.step = step;
    this.status = status;
    this.invalidGrant = invalidGrant;
  }
}

async function call(
  fetch: GarminFetch,
  step: string,
  url: string,
  init: RequestInit,
): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(GARMIN_TIMEOUT_MS) });
  } catch {
    throw new GarminApiError(step, null);
  }
  if (res.ok) return res;
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  throw new GarminApiError(step, res.status, body?.error === "invalid_grant");
}

const isText = (v: unknown): v is string => typeof v === "string" && v !== "";

export async function requestGarminTokens(
  fetch: GarminFetch,
  config: GarminConfig,
  grant: Record<string, string> & { grant_type: "authorization_code" | "refresh_token" },
): Promise<GarminTokens> {
  const requestedAt = Date.now();
  const res = await call(fetch, "token", TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      ...grant,
    }).toString(),
  });
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  const expiry = (seconds: unknown) =>
    typeof seconds === "number" && seconds > 0
      ? new Date(requestedAt + seconds * 1000).toISOString()
      : null;
  const accessExpiresAt = expiry(body?.expires_in);
  if (!isText(body?.access_token) || !isText(body.refresh_token) || !accessExpiresAt)
    throw new GarminApiError("token", null);
  return {
    access: body.access_token,
    refresh: body.refresh_token,
    accessExpiresAt,
    refreshExpiresAt: expiry(body.refresh_token_expires_in),
  };
}

const bearer = (access: string) => ({ Authorization: `Bearer ${access}` });

export async function getGarminUserId(fetch: GarminFetch, access: string): Promise<string> {
  const res = await call(fetch, "id", `${USER_URL}/id`, { method: "GET", headers: bearer(access) });
  const body = (await res.json().catch(() => null)) as { userId?: unknown } | null;
  if (!isText(body?.userId)) throw new GarminApiError("id", null);
  return body.userId;
}

export async function getGarminPermissions(fetch: GarminFetch, access: string): Promise<string[]> {
  const res = await call(fetch, "permissions", `${USER_URL}/permissions`, {
    method: "GET",
    headers: bearer(access),
  });
  const body: unknown = await res.json().catch(() => null);
  // O exemplo do guia, {["ACTIVITY_EXPORT", ...]}, não é JSON válido. Aceita a
  // lista direta ou dentro de um objeto de um campo só; o resto é erro.
  const values = body && typeof body === "object" ? Object.values(body) : [];
  const list = Array.isArray(body) ? body : values.length === 1 ? values[0] : null;
  if (!Array.isArray(list) || !list.every(isText)) throw new GarminApiError("permissions", null);
  return list;
}

export async function deleteGarminRegistration(fetch: GarminFetch, access: string): Promise<void> {
  await call(fetch, "registration", `${USER_URL}/registration`, {
    method: "DELETE",
    headers: bearer(access),
  });
}

// ── Training API (training-api-workouts.json) ─────────────────────────────────
// Confirmado em 2026-12-23 com um envio real. O arquivo dá o servidor ".../training-api/workout"
// e os caminhos "/workout" e "/schedule". Juntar ao pé da letra repetiria
// "workout"; aqui o trecho repetido do servidor foi tratado como o próprio caminho.
export const GARMIN_WORKOUT_URL = "https://apis.garmin.com/training-api/workout";
export const GARMIN_SCHEDULE_URL = "https://apis.garmin.com/training-api/schedule";

const sendJson = (access: string, body: unknown): RequestInit => ({
  method: "POST",
  headers: { ...bearer(access), "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

const isId = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);

export async function createGarminWorkout(
  fetch: GarminFetch,
  access: string,
  workout: GarminWorkout,
): Promise<{ workoutId: number; intact: boolean }> {
  const res = await call(fetch, "workout", GARMIN_WORKOUT_URL, sendJson(access, workout));
  const body = (await res.json().catch(() => null)) as {
    workoutId?: unknown;
    steps?: unknown;
  } | null;
  if (!isId(body?.workoutId)) throw new GarminApiError("workout", null);
  return { workoutId: body.workoutId, intact: sameGarminStructure(workout, body.steps) };
}

/** `date` em AAAA-MM-DD. */
export async function scheduleGarminWorkout(
  fetch: GarminFetch,
  access: string,
  workoutId: number,
  date: string,
): Promise<void> {
  await call(fetch, "schedule", GARMIN_SCHEDULE_URL, sendJson(access, { workoutId, date }));
}

export type GarminSchedule = { scheduleId: number; workoutId: number; date: string };

/** Treinos agendados entre duas datas (AAAA-MM-DD), inclusive. */
export async function listGarminSchedules(
  fetch: GarminFetch,
  access: string,
  startDate: string,
  endDate: string,
): Promise<GarminSchedule[]> {
  const query = new URLSearchParams({ startDate, endDate });
  const res = await call(fetch, "schedule", `${GARMIN_SCHEDULE_URL}?${query}`, {
    method: "GET",
    headers: bearer(access),
  });
  const list: unknown = await res.json().catch(() => null);
  if (!Array.isArray(list)) throw new GarminApiError("schedule", null);
  return (list as Partial<GarminSchedule>[]).filter(
    (s): s is GarminSchedule =>
      isId(s?.scheduleId) &&
      isId(s.workoutId) &&
      typeof s.date === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(s.date),
  );
}

/** Muda o dia de um treino já agendado. Sem agendamento na data antiga, cria um. */
export async function rescheduleGarminWorkout(
  fetch: GarminFetch,
  access: string,
  workoutId: number,
  date: string,
  newDate: string,
): Promise<void> {
  const list = await listGarminSchedules(fetch, access, date, date);
  const found = list.find((s) => s.workoutId === workoutId);
  if (!found) return scheduleGarminWorkout(fetch, access, workoutId, newDate);
  await call(fetch, "schedule", `${GARMIN_SCHEDULE_URL}/${found.scheduleId}`, {
    ...sendJson(access, { scheduleId: found.scheduleId, workoutId, date: newDate }),
    method: "PUT",
  });
}

export async function deleteGarminWorkout(
  fetch: GarminFetch,
  access: string,
  workoutId: number,
): Promise<void> {
  await call(fetch, "workout", `${GARMIN_WORKOUT_URL}/${workoutId}`, {
    method: "DELETE",
    headers: bearer(access),
  });
}
