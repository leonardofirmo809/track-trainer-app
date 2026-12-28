// Webhooks da Garmin: Deregistrations, User Permissions Change, Activities e
// Activity Details.
// "activities" espera os dados dentro do aviso (Push) e serve também para as
// atividades manuais, que têm os mesmos campos (garmin-activities.ts).
// "activity-details" traz voltas e amostras (garmin-run-details.ts), também em Push.
//
// O guia público garante apenas que toda notificação traz o User ID; o corpo
// exato não está nele. Então só o campo "userId" é lido, em qualquer nível, e
// nada mais do conteúdo é usado, gravado ou registrado em log.
//
// O guia também não descreve assinatura. A origem é provada por uma chave
// secreta na própria URL cadastrada no portal.
import {
  handleGarminDeregistration,
  isGarminSyncAllowed,
  refreshGarminPermissions,
  type GarminSessionDeps,
} from "./garmin-session.server.ts";
import { collectGarminRuns, type GarminRun } from "./garmin-activities.ts";
import { collectGarminRunDetails, type RunDetails } from "./garmin-run-details.ts";
import { hashGarminToken } from "./garmin-crypto.server.ts";

const MAX_BODY = 1_000_000;
/** Uma amostra por segundo: horas de corrida passam de 1 MB. A memória do Worker é 128 MB. */
const MAX_DETAILS_BODY = 12_000_000;
const MAX_DEPTH = 6;

const KINDS = ["deregistrations", "permissions", "activities", "activity-details"] as const;
export type GarminWebhookKind = (typeof KINDS)[number];
const isKind = (kind: string): kind is GarminWebhookKind =>
  (KINDS as readonly string[]).includes(kind);

/**
 * Por que algo de um aviso não foi aproveitado. unknown_athlete = nenhuma conta
 * conectada; not_allowed = sem conexão ativa, permissão ou aceite; other_sport = não é
 * corrida; unusable = detalhe de outro esporte ou sem amostras; duplicate = nada mudou;
 * stale = versão anterior à gravada; conflict = não dá para saber qual é a mais nova,
 * fica a gravada (ver garmin_activity_issues).
 */
export type GarminSkipReason =
  | "too_large"
  | "invalid_body"
  | "no_data"
  | "other_sport"
  | "unusable"
  | "unknown_athlete"
  | "not_allowed"
  | "duplicate"
  | "stale"
  | "conflict"
  | "error";
export type GarminTally = {
  /** Corridas, detalhes ou atletas atendidos. */
  handled: number;
  skipped: Partial<Record<GarminSkipReason, number>>;
};
const newTally = (): GarminTally => ({ handled: 0, skipped: {} });
const skip = (tally: GarminTally, reason: GarminSkipReason, count = 1) => {
  if (count > 0) tally.skipped[reason] = (tally.skipped[reason] ?? 0) + count;
};

/** O que fica registrado de cada aviso: nada do atleta, do conteúdo ou do endereço. */
export type GarminNotice = GarminTally & {
  kind: GarminWebhookKind | "outro";
  status: number;
  durationMs: number;
};

/** not_allowed = o atleta retirou o consentimento. */
export type GarminReceived =
  | "saved"
  | "updated"
  | "duplicate"
  | "stale"
  | "conflict"
  | "not_allowed";
export type GarminWebhookDeps = GarminSessionDeps & {
  /** Atômicos e seguros de repetir, em qualquer ordem. */
  activities: {
    /** Os dados extras só são gravados com o aceite dos detalhes. */
    receive(userId: string, run: GarminRun): Promise<GarminReceived>;
    receiveDetails(userId: string, startedAt: string, details: RunDetails): Promise<GarminReceived>;
  };
};
const count = (tally: GarminTally, result: GarminReceived) => {
  if (result === "saved" || result === "updated") tally.handled++;
  else skip(tally, result);
};

const reply = (status: number) =>
  new Response(null, { status, headers: { "Cache-Control": "no-store" } });

export function collectGarminUserIds(value: unknown, depth = 0, found = new Set<string>()) {
  if (!value || typeof value !== "object" || depth > MAX_DEPTH) return found;
  for (const [key, child] of Object.entries(value)) {
    if (key === "userId" && typeof child === "string" && child) found.add(child);
    else collectGarminUserIds(child, depth + 1, found);
  }
  return found;
}

/** Compara os hashes: o tempo gasto não revela quantos caracteres acertaram. */
export async function isGarminWebhookKey(given: string, secret: string | undefined) {
  const expected = secret?.trim(); // o PowerShell acrescenta quebra de linha
  if (!expected || expected.length < 32) return false;
  const [a, b] = await Promise.all([hashGarminToken(given), hashGarminToken(expected)]);
  return a === b;
}

/** Atende e registra. Um erro inesperado vira 503; falha no registro não muda a resposta. */
export async function answerGarminWebhook(
  kind: string,
  request: Request,
  loadDeps: () => Promise<GarminWebhookDeps>,
  save: (notice: GarminNotice) => Promise<void>,
): Promise<Response> {
  const message = (e: unknown) => (e instanceof Error ? e.message : "erro desconhecido");
  const startedAt = Date.now();
  const tally = newTally();
  let response: Response;
  try {
    response = await handleGarminWebhook(kind, request, loadDeps, tally);
  } catch (e) {
    skip(tally, "error");
    console.error("[Garmin] webhook:", message(e));
    response = reply(503);
  }
  try {
    await save({
      kind: isKind(kind) ? kind : "outro",
      status: response.status,
      durationMs: Date.now() - startedAt,
      ...tally,
    });
  } catch (e) {
    console.error("[Garmin] registro do aviso:", message(e));
  }
  return response;
}

export async function handleGarminWebhook(
  kind: string,
  request: Request,
  loadDeps: () => Promise<GarminWebhookDeps>,
  tally = newTally(),
): Promise<Response> {
  if (!isKind(kind)) return reply(404);
  const limit = kind === "activity-details" ? MAX_DETAILS_BODY : MAX_BODY;
  const tooBig = () => {
    console.error(`[Garmin] webhook ${kind}: corpo maior que ${limit} bytes.`);
    skip(tally, "too_large");
    return reply(413);
  };
  if (Number(request.headers.get("content-length") ?? 0) > limit) return tooBig();
  const text = await request.text();
  if (text.length > limit) return tooBig();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    skip(tally, "invalid_body");
    return reply(400);
  }
  if (kind === "activities") return receiveRuns(body, loadDeps, tally);
  if (kind === "activity-details") return receiveDetails(body, loadDeps, tally);
  const ids = collectGarminUserIds(body);
  if (ids.size === 0) {
    console.error(`[Garmin] webhook ${kind}: nenhum userId no corpo.`);
    skip(tally, "no_data");
    return reply(400);
  }

  const deps = await loadDeps();
  let failed = 0;
  for (const garminUserId of ids) {
    try {
      const userId = await deps.store.findUserByGarminId(garminUserId);
      if (!userId) {
        skip(tally, "unknown_athlete"); // ou já desconectado: nada a fazer
        continue;
      }
      if (kind === "deregistrations") await handleGarminDeregistration(deps, userId);
      else await refreshGarminPermissions(deps, userId, "garmin");
      tally.handled++;
    } catch (e) {
      failed++;
      skip(tally, "error");
      console.error(
        `[Garmin] webhook ${kind}:`,
        e instanceof Error ? e.message : "erro desconhecido",
      );
    }
  }
  // Repetir é seguro: as duas operações são idempotentes.
  return reply(failed ? 503 : 200);
}

async function receiveRuns(
  body: unknown,
  loadDeps: () => Promise<GarminWebhookDeps>,
  tally: GarminTally,
): Promise<Response> {
  const { found, runs } = collectGarminRuns(body);
  if (found === 0) {
    // Provável aviso no modo Ping, sem os dados: o portal precisa estar em Push.
    console.error("[Garmin] webhook activities: nenhuma atividade no corpo.");
    skip(tally, "no_data");
    return reply(400);
  }
  skip(tally, "other_sport", found - runs.length);
  if (runs.length === 0) return reply(200);

  const deps = await loadDeps();
  const byAthlete = new Map<string, GarminRun[]>();
  for (const run of runs)
    byAthlete.set(run.garminUserId, [...(byAthlete.get(run.garminUserId) ?? []), run]);
  let failed = 0;
  const fail = (e: unknown, runs = 1) => {
    failed++;
    skip(tally, "error", runs);
    console.error(
      "[Garmin] webhook activities:",
      e instanceof Error ? e.message : "erro desconhecido",
    );
  };
  for (const [garminUserId, own] of byAthlete) {
    let userId: string | null;
    try {
      userId = await deps.store.findUserByGarminId(garminUserId);
      if (!userId) {
        skip(tally, "unknown_athlete", own.length);
        continue;
      }
      if (!(await isGarminSyncAllowed(deps.store, userId, "activities"))) {
        skip(tally, "not_allowed", own.length);
        continue;
      }
    } catch (e) {
      fail(e, own.length);
      continue;
    }
    // Uma corrida com problema não impede as outras; o 503 faz a Garmin repetir todas.
    for (const run of own)
      try {
        count(tally, await deps.activities.receive(userId, run));
      } catch (e) {
        fail(e);
      }
  }
  return reply(failed ? 503 : 200);
}

async function receiveDetails(
  body: unknown,
  loadDeps: () => Promise<GarminWebhookDeps>,
  tally: GarminTally,
): Promise<Response> {
  const { found, details } = collectGarminRunDetails(body);
  if (found === 0) {
    console.error("[Garmin] webhook activity-details: nenhum detalhe no corpo.");
    skip(tally, "no_data");
    return reply(400);
  }
  skip(tally, "unusable", found - details.length);
  if (details.length === 0) return reply(200);
  const deps = await loadDeps();
  let failed = 0;
  for (const d of details) {
    try {
      const userId = await deps.store.findUserByGarminId(d.garminUserId);
      if (!userId) skip(tally, "unknown_athlete");
      else if (await isGarminSyncAllowed(deps.store, userId, "activity_details"))
        count(tally, await deps.activities.receiveDetails(userId, d.startedAt, d.details));
      else skip(tally, "not_allowed");
    } catch (e) {
      failed++;
      skip(tally, "error");
      console.error(
        "[Garmin] webhook activity-details:",
        e instanceof Error ? e.message : "erro desconhecido",
      );
    }
  }
  return reply(failed ? 503 : 200);
}
