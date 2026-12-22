// Webhooks COMMON da Garmin: Deregistrations e User Permissions Change.
//
// O guia público garante apenas que toda notificação traz o User ID; o corpo
// exato não está nele. Então só o campo "userId" é lido, em qualquer nível, e
// nada mais do conteúdo é usado, gravado ou registrado em log.
//
// O guia também não descreve assinatura. A origem é provada por uma chave
// secreta na própria URL cadastrada no portal.
import {
  handleGarminDeregistration,
  refreshGarminPermissions,
  type GarminSessionDeps,
} from "./garmin-session.server.ts";
import { hashGarminToken } from "./garmin-crypto.server.ts";

const MAX_BODY = 1_000_000;
const MAX_DEPTH = 6;

export type GarminWebhookKind = "deregistrations" | "permissions";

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

export async function handleGarminWebhook(
  kind: string,
  request: Request,
  loadDeps: () => Promise<GarminSessionDeps>,
): Promise<Response> {
  if (kind !== "deregistrations" && kind !== "permissions") return reply(404);
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) return reply(413);
  const text = await request.text();
  if (text.length > MAX_BODY) return reply(413);
  let ids: Set<string>;
  try {
    ids = collectGarminUserIds(JSON.parse(text));
  } catch {
    return reply(400);
  }
  if (ids.size === 0) {
    console.error(`[Garmin] webhook ${kind}: nenhum userId no corpo.`);
    return reply(400);
  }

  const deps = await loadDeps();
  let failed = 0;
  for (const garminUserId of ids) {
    try {
      const userId = await deps.store.findUserByGarminId(garminUserId);
      if (!userId) continue; // desconhecido ou já desconectado: nada a fazer
      if (kind === "deregistrations") await handleGarminDeregistration(deps, userId);
      else await refreshGarminPermissions(deps, userId, "garmin");
    } catch (e) {
      failed++;
      console.error(
        `[Garmin] webhook ${kind}:`,
        e instanceof Error ? e.message : "erro desconhecido",
      );
    }
  }
  // Repetir é seguro: as duas operações são idempotentes.
  return reply(failed ? 503 : 200);
}
