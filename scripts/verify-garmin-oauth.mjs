/**
 * Verifica a gravação da conexão Garmin no Supabase LOCAL, com a Garmin
 * simulada: state de uso único sob concorrência, vencimento, tokens cifrados,
 * conta já em uso, reconexão, histórico de consentimentos, renovação simultânea,
 * webhooks, desconexão e isolamento entre atletas.
 *
 * Lê SUPABASE_URL e a chave de .dev.vars e recusa qualquer host não local.
 * Cria dois usuários descartáveis e apaga só eles no fim.
 *
 * Requer as migrations garmin_* no banco local (npx supabase migration up).
 * Run: node scripts/verify-garmin-oauth.mjs
 */
import { readFileSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import {
  finishGarminOAuth,
  loadGarminConfig,
  startGarminOAuth,
} from "../src/lib/garmin-oauth.server.ts";
import {
  createGarminStore,
  replaceGarminConsents,
  revokeGarminConsent,
} from "../src/lib/garmin-store.server.ts";
import { getGarminPermissions } from "../src/lib/garmin-api.server.ts";
import {
  disconnectGarmin,
  runGarminMaintenance,
  withGarminSync,
} from "../src/lib/garmin-session.server.ts";
import { handleGarminWebhook } from "../src/lib/garmin-webhook.server.ts";
import { GARMIN_REDIRECT_URI } from "../src/lib/garmin-feature.ts";
import { createGarminMock } from "../tests/support/garmin-mock.ts";

const vars = Object.fromEntries(
  [
    ...readFileSync(new URL("../.dev.vars", import.meta.url), "utf8").matchAll(
      /^([A-Z_]+)=["']?(.*?)["']?\r?$/gm,
    ),
  ].map((m) => [m[1], m[2]]),
);
if (!["127.0.0.1", "localhost"].includes(new URL(vars.SUPABASE_URL).hostname))
  throw new Error("Recusado: SUPABASE_URL não é local.");

const db = createClient(vars.SUPABASE_URL, vars.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const env = {
  GARMIN_CLIENT_ID: "cliente-ficticio",
  GARMIN_CLIENT_SECRET: "segredo-ficticio",
  GARMIN_TOKEN_KEYS: `1:${randomBytes(32).toString("base64")}`,
};
const garmin = createGarminMock({
  clientId: env.GARMIN_CLIENT_ID,
  clientSecret: env.GARMIN_CLIENT_SECRET,
  redirectUri: GARMIN_REDIRECT_URI,
});
let calls = [];
let garminDown = false;
const deps = {
  config: await loadGarminConfig(env),
  store: createGarminStore(db),
  fetch: async (url, init) => {
    calls.push(`${init.method} ${url.split("/").pop()}`);
    if (garminDown) return new Response(null, { status: 503 });
    return garmin.fetch(url, init);
  },
};

let failed = 0;
function ok(pass, name) {
  if (!pass) failed++;
  console.log(`${pass ? "PASS" : "FAIL"} ${name}`);
}
async function must(query) {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data;
}
const users = [];
async function createUser() {
  const { data, error } = await db.auth.admin.createUser({
    email: `garmin-${randomUUID()}@example.test`,
    email_confirm: true,
    user_metadata: { signup_type: "runner" },
  });
  if (error) throw error;
  users.push(data.user.id);
  return data.user.id;
}
const athlete = { userId: `garmin-${randomUUID()}`, permissions: ["ACTIVITY_EXPORT"] };
async function begin(userId, as = athlete) {
  const { url, browserToken } = await startGarminOAuth(deps, userId);
  return { params: garmin.approve(url, as).searchParams, browserToken };
}
const finish = (input) => finishGarminOAuth(deps, input, () => true);
const connection = (userId) =>
  must(db.from("garmin_connections").select("*").eq("user_id", userId).maybeSingle());

try {
  const [a, b] = [await createUser(), await createUser()];

  const first = await begin(a);
  ok(
    (await finish({ ...first, browserToken: "outro" })) === "expirado",
    "outro navegador recusado",
  );
  const race = await Promise.all(Array.from({ length: 5 }, () => finish(first)));
  ok(
    race.filter((r) => r === "conectado").length === 1 &&
      race.filter((r) => r === "expirado").length === 4,
    "5 retornos simultâneos: só um conclui",
  );
  const row = await connection(a);
  ok(row.status === "connected" && row.garmin_user_id === athlete.userId, "conexão gravada");
  ok(/^v1\./.test(row.access_token_enc) && /^v1\./.test(row.refresh_token_enc), "tokens cifrados");

  ok((await finish(await begin(b))) === "em-uso", "conta Garmin de outro atleta recusada");
  ok((await connection(b)) === null, "nada gravado para o segundo atleta");

  const late = await begin(b);
  await must(
    db
      .from("garmin_oauth_states")
      .update({ expires_at: new Date(Date.now() - 1000).toISOString() })
      .eq("user_id", b),
  );
  ok((await finish(late)) === "expirado", "state vencido recusado");

  await must(
    db
      .from("garmin_connections")
      .update({
        status: "disconnected",
        access_token_enc: null,
        refresh_token_enc: null,
        disconnected_at: new Date().toISOString(),
      })
      .eq("user_id", a),
  );
  ok((await finish(await begin(a))) === "conectado", "reconecta após desconectar");
  const again = await connection(a);
  ok(again.status === "connected" && again.disconnected_at === null, "reconexão limpa o estado");

  await replaceGarminConsents(db, {
    userId: a,
    purposes: ["activities", "workouts"],
    guardianName: null,
  });
  await replaceGarminConsents(db, {
    userId: a,
    purposes: ["activities"],
    guardianName: "Responsável Fictício",
  });
  const consents = await must(db.from("garmin_consents").select("*").eq("user_id", a));
  const active = consents.filter((c) => c.revoked_at === null);
  ok(consents.length === 3, "histórico de consentimentos preservado");
  ok(
    active.length === 1 &&
      active[0].purpose === "activities" &&
      active[0].granted_by === "guardian",
    "só o último aceite fica ativo",
  );

  // ── Renovação, webhooks e desconexão ──────────────────────────────────────
  const other = { userId: `garmin-${randomUUID()}`, permissions: ["ACTIVITY_EXPORT"] };
  await finish(await begin(b, other));
  await replaceGarminConsents(db, { userId: b, purposes: ["activities"], guardianName: null });
  const sync = (id) =>
    withGarminSync(deps, id, "activities", (t) => getGarminPermissions(deps.fetch, t));
  const outcome = (p) => p.then(() => "ok").catch((e) => e.constructor.name);
  const patch = (id, values) =>
    must(db.from("garmin_connections").update(values).eq("user_id", id).select("user_id"));

  const old = await connection(a);
  await patch(a, { access_expires_at: new Date(Date.now() + 60_000).toISOString() });
  calls = [];
  const uses = await Promise.all(Array.from({ length: 8 }, () => outcome(sync(a))));
  const renewed = await connection(a);
  ok(
    uses.every((u) => u === "ok") && calls.filter((c) => c === "POST token").length === 1,
    "8 usos simultâneos: uma única renovação",
  );
  ok(
    /^v1\./.test(renewed.refresh_token_enc) &&
      renewed.refresh_token_enc !== old.refresh_token_enc &&
      renewed.refresh_lock_until === null,
    "tokens renovados cifrados e trava solta",
  );

  const webhook = (kind, id) =>
    handleGarminWebhook(
      kind,
      new Request("https://exemplo.test/", {
        method: "POST",
        body: JSON.stringify([{ userId: id }]),
      }),
      async () => deps,
    );
  garminDown = true;
  ok((await webhook("permissions", athlete.userId)).status === 503, "permissões sem resposta: 503");
  ok((await outcome(sync(a))) === "GarminNotAllowedError", "conexão suspensa não sincroniza");
  ok((await outcome(sync(b))) !== "GarminNotAllowedError", "outro atleta não foi suspenso");
  garminDown = false;
  ok((await webhook("permissions", athlete.userId)).status === 200, "permissões confirmadas");
  ok((await outcome(sync(a))) === "ok", "sincronização volta após confirmar");

  ok((await revokeGarminConsent(db, a, "activities")) === 0, "consentimento retirado");
  calls = [];
  ok(
    (await outcome(sync(a))) === "GarminNotAllowedError" && calls.length === 0,
    "sem consentimento, nada é pedido à Garmin",
  );

  garminDown = true;
  ok((await disconnectGarmin(deps, a)) === "pending", "Garmin fora do ar: saída pendente");
  garminDown = false;
  await runGarminMaintenance(deps);
  const gone = await connection(a);
  ok(
    gone.status === "disconnected" && gone.access_token_enc === null && !gone.refresh_token_enc,
    "manutenção conclui a saída e apaga os tokens",
  );
  ok((await outcome(sync(b))) === "ok", "outro atleta continua sincronizando");
  await webhook("deregistrations", other.userId);
  ok(
    (await connection(b)).status === "connected",
    "aviso atrasado não derruba quem acabou de reconectar",
  );
  await must(
    db
      .from("garmin_connections")
      .update({ connected_at: new Date(Date.now() - 2 * 3_600_000).toISOString() })
      .eq("user_id", b)
      .select("user_id"),
  );
  ok((await webhook("deregistrations", other.userId)).status === 200, "desregistro aceito");
  ok((await connection(b)).disconnect_reason === "garmin", "desregistro encerra a conexão");

  const audit = await must(db.from("garmin_audit_events").select("*").in("user_id", [a, b]));
  const text = JSON.stringify(audit);
  ok(
    audit.some((e) => e.event === "refreshed") &&
      !/v1\.|segredo|garmin-/.test(text) &&
      !text.includes(renewed.refresh_token_enc),
    "auditoria registrada sem credenciais",
  );
} finally {
  for (const id of users) {
    const { error } = await db.auth.admin.deleteUser(id);
    if (error) {
      failed++;
      console.error(`Usuário de teste não removido: ${id}`);
    }
  }
}
console.log(failed ? `\n${failed} falharam.` : "\nTudo passou.");
process.exit(failed ? 1 : 0);
