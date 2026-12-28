// Run with: node --test tests/unit
// Renovação, desconexão, webhooks e trava de consentimento com a Garmin
// simulada. Somente dados sintéticos; nenhuma rede ou banco.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { GARMIN_REDIRECT_URI } from "../../src/lib/garmin-feature.ts";
import {
  finishGarminOAuth,
  loadGarminConfig,
  startGarminOAuth,
} from "../../src/lib/garmin-oauth.server.ts";
import { getGarminPermissions } from "../../src/lib/garmin-api.server.ts";
import {
  GarminEndedError,
  GarminNotAllowedError,
  disconnectGarmin,
  refreshGarminPermissions,
  runGarminMaintenance,
  withGarminSync,
} from "../../src/lib/garmin-session.server.ts";
import {
  answerGarminWebhook,
  collectGarminUserIds,
  handleGarminWebhook,
  isGarminWebhookKey,
  type GarminReceived,
} from "../../src/lib/garmin-webhook.server.ts";
import type { GarminRun } from "../../src/lib/garmin-activities.ts";
import type { RunDetails } from "../../src/lib/garmin-run-details.ts";
import { createGarminMemoryStore } from "../support/garmin-memory-store.ts";
import { createGarminMock } from "../support/garmin-mock.ts";

type Fail = (url: string, init: RequestInit) => Response | Error | undefined;

async function setup() {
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
  const memory = createGarminMemoryStore();
  const calls: string[] = [];
  const control: { fail?: Fail; saveFails?: boolean; badRun?: string } = {};
  const saved: { userId: string; run: GarminRun }[] = [];
  const savedDetails: { userId: string; startedAt: string; details: RunDetails }[] = [];
  const deps = {
    config: await loadGarminConfig(env),
    store: memory.store,
    activities: {
      // As regras de versão são do banco: scripts/verify-garmin-results.mjs.
      async receive(userId: string, run: GarminRun): Promise<GarminReceived> {
        if (control.saveFails || run.summaryId === control.badRun)
          throw new Error("banco fora do ar");
        if (saved.some((s) => s.userId === userId && s.run.summaryId === run.summaryId))
          return "duplicate";
        saved.push({ userId, run });
        return "saved";
      },
      async receiveDetails(
        userId: string,
        startedAt: string,
        details: RunDetails,
      ): Promise<GarminReceived> {
        if (control.saveFails) throw new Error("banco fora do ar");
        savedDetails.push({ userId, startedAt, details });
        return "saved";
      },
    },
    sleep: () => new Promise<void>((r) => setTimeout(r, 1)),
    fetch: async (url: string, init: RequestInit) => {
      const grant = new URLSearchParams(String(init.body ?? "")).get("grant_type");
      calls.push(`${init.method} ${url.split("/").pop()}${grant ? ` ${grant}` : ""}`);
      await new Promise((r) => setTimeout(r, 2));
      const failure = control.fail?.(url, init);
      if (failure instanceof Error) throw failure;
      return failure ?? garmin.fetch(url, init);
    },
  };
  async function connect(user: string, garminId = `garmin-${user}`) {
    const { url, browserToken } = await startGarminOAuth(deps, user);
    const params = garmin.approve(url, {
      userId: garminId,
      permissions: ["ACTIVITY_EXPORT", "WORKOUT_IMPORT"],
    }).searchParams;
    assert.equal(await finishGarminOAuth(deps, { params, browserToken }, () => true), "conectado");
    memory.consents.set(user, new Set(["activities"]));
    calls.length = 0;
    memory.events.length = 0;
    return memory.connections.get(user)!;
  }
  const expire = (user: string) => {
    memory.connections.get(user)!.accessExpiresAt = new Date(Date.now() + 599_000).toISOString();
  };
  const refreshes = () => calls.filter((c) => c.endsWith("refresh_token")).length;
  const sync = (user: string) =>
    withGarminSync(deps, user, "activities", (t) => getGarminPermissions(deps.fetch, t));
  const eventNames = () => memory.events.map((e) => e.event);
  return {
    ...memory,
    garmin,
    saved,
    savedDetails,
    deps,
    calls,
    control,
    connect,
    expire,
    refreshes,
    sync,
    eventNames,
  };
}

test("refresh: only within 10 minutes of expiry, and stores new encrypted tokens", async () => {
  const t = await setup();
  const row = await t.connect("a");
  await t.sync("a");
  assert.equal(t.refreshes(), 0);
  const before = { ...row };
  t.expire("a");
  await t.sync("a");
  assert.equal(t.refreshes(), 1);
  assert.match(row.accessTokenEnc, /^v1\./);
  assert.notEqual(row.accessTokenEnc, before.accessTokenEnc);
  assert.notEqual(row.refreshTokenEnc, before.refreshTokenEnc);
  assert.equal(row.lockUntil, null);
  assert.deepEqual(t.eventNames(), ["refreshed"]);
});

test("refresh: 10 simultaneous uses renew once and all succeed", async () => {
  const t = await setup();
  await t.connect("a");
  t.expire("a");
  const all = await Promise.all(Array.from({ length: 10 }, () => t.sync("a")));
  assert.equal(all.length, 10);
  assert.equal(t.refreshes(), 1);
});

test("refresh: a lock left by a dead process expires", async () => {
  const t = await setup();
  const row = await t.connect("a");
  t.expire("a");
  row.lockUntil = new Date(Date.now() - 1).toISOString();
  await t.sync("a");
  assert.equal(t.refreshes(), 1);
});

test("refresh: an access token refused early is renewed and the call retried", async () => {
  const t = await setup();
  await t.connect("a");
  let refused = false;
  t.control.fail = (url) => {
    if (refused || !url.endsWith("/permissions")) return;
    refused = true;
    return new Response(null, { status: 401 });
  };
  assert.deepEqual(await t.sync("a"), ["ACTIVITY_EXPORT", "WORKOUT_IMPORT"]);
  assert.equal(t.refreshes(), 1);
});

test("revoked or expired tokens end the connection and erase the tokens", async () => {
  const invalid = await setup();
  const a = await invalid.connect("a");
  invalid.expire("a");
  invalid.control.fail = () => Response.json({ error: "invalid_grant" }, { status: 400 });
  await assert.rejects(invalid.sync("a"), GarminEndedError);
  assert.deepEqual([a.status, a.reason, a.refreshTokenEnc], ["disconnected", "token_invalid", ""]);

  const expired = await setup();
  const b = await expired.connect("b");
  expired.expire("b");
  b.refreshExpiresAt = new Date(Date.now() - 1).toISOString();
  await assert.rejects(expired.sync("b"), GarminEndedError);
  assert.deepEqual(
    [b.status, b.reason, expired.calls.length],
    ["disconnected", "token_expired", 0],
  );

  const refused = await setup();
  const c = await refused.connect("c");
  refused.control.fail = (url) =>
    url.endsWith("/permissions") ? new Response(null, { status: 401 }) : undefined;
  await assert.rejects(refused.sync("c"), GarminEndedError);
  assert.equal(c.reason, "token_invalid");
});

test("outages and our own bad credentials never end a connection", async () => {
  const failures: Fail[] = [
    () => new Response(null, { status: 503 }),
    () => new Error("rede"),
    () => Response.json({ error: "invalid_client" }, { status: 401 }),
    () => new Response("<html>", { status: 400 }),
    () => Response.json({ access_token: "incompleto" }),
  ];
  for (const fail of failures) {
    const t = await setup();
    const row = await t.connect("a");
    t.expire("a");
    t.control.fail = fail;
    await assert.rejects(t.sync("a"));
    assert.equal(row.status, "connected");
    assert.equal(row.lockUntil, null);
    assert.deepEqual(t.eventNames(), ["refresh_failed"]);
    t.control.fail = undefined;
    await t.sync("a");
  }
});

test("sync stops without consent, permission or an active connection", async () => {
  const t = await setup();
  const row = await t.connect("a");
  const blocked = async () => {
    t.calls.length = 0;
    await assert.rejects(t.sync("a"), GarminNotAllowedError);
    assert.deepEqual(t.calls, [], "nada pode ser pedido à Garmin");
  };
  t.consents.set("a", new Set(["workouts"]));
  await blocked();
  t.consents.set("a", new Set(["activities"]));
  row.permissions = ["WORKOUT_IMPORT"];
  await blocked();
  row.permissions = ["ACTIVITY_EXPORT"];
  row.status = "suspended";
  await blocked();
  row.status = "connected";
  await t.sync("a");
});

test("consent revoked while the token renews still blocks the call", async () => {
  const t = await setup();
  await t.connect("a");
  t.expire("a");
  t.control.fail = () => {
    t.consents.delete("a");
    return undefined;
  };
  await assert.rejects(t.sync("a"), GarminNotAllowedError);
  assert.deepEqual(t.calls, ["POST token refresh_token"]);
});

test("disconnect revokes at Garmin, erases tokens and allows reconnecting", async () => {
  const t = await setup();
  const row = await t.connect("a");
  assert.equal(await disconnectGarmin(t.deps, "a"), "disconnected");
  assert.deepEqual(t.calls, ["DELETE registration"]);
  assert.deepEqual([row.status, row.reason, row.accessTokenEnc], ["disconnected", "athlete", ""]);
  assert.equal(t.consents.has("a"), false);
  assert.deepEqual(t.eventNames(), ["disconnect_requested", "disconnected"]);
  assert.equal(await disconnectGarmin(t.deps, "a"), "disconnected", "repetir não falha");
  assert.equal(t.calls.length, 1);
  await t.connect("a");
});

test("disconnect with Garmin down stops at once and maintenance finishes it", async () => {
  const t = await setup();
  const row = await t.connect("a");
  t.control.fail = () => new Response(null, { status: 500 });
  assert.equal(await disconnectGarmin(t.deps, "a"), "pending");
  assert.equal(row.status, "suspended");
  await assert.rejects(t.sync("a"), GarminNotAllowedError);
  assert.deepEqual(await runGarminMaintenance(t.deps), { done: 0, failed: 1 });
  t.control.fail = undefined;
  await refreshGarminPermissions(t.deps, "a", "garmin");
  assert.equal(row.status, "suspended", "mudança de permissão não reativa quem pediu para sair");
  assert.deepEqual(await runGarminMaintenance(t.deps), { done: 1, failed: 0 });
  assert.equal(row.status, "disconnected");
});

test("maintenance renews idle connections before the refresh token expires", async () => {
  const t = await setup();
  const idle = await t.connect("a");
  await t.connect("b");
  idle.refreshExpiresAt = new Date(Date.now() + 86_400_000).toISOString();
  assert.deepEqual(await runGarminMaintenance(t.deps), { done: 1, failed: 0 });
  assert.equal(t.refreshes(), 1);
  assert.ok(Date.parse(idle.refreshExpiresAt!) > Date.now() + 80 * 86_400_000);
});

const post = (body: unknown) =>
  new Request("https://exemplo.test/", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

test("webhook deregistration ends only the named athlete, without calling Garmin", async () => {
  const t = await setup();
  const a = await t.connect("a");
  const b = await t.connect("b");
  a.connectedAt = new Date(Date.now() - 3_601_000).toISOString();
  t.calls.length = 0;
  const send = () =>
    handleGarminWebhook(
      "deregistrations",
      post({ lista: [{ userId: "garmin-a" }, { userId: "desconhecido" }] }),
      async () => t.deps,
    );
  assert.equal((await send()).status, 200);
  assert.deepEqual([a.status, a.reason, a.refreshTokenEnc], ["disconnected", "garmin", ""]);
  assert.equal(b.status, "connected");
  assert.equal((await send()).status, 200, "aviso repetido");
  assert.deepEqual(t.calls, []);
  assert.deepEqual(t.eventNames(), ["disconnected"]);
});

test("a deregistration right after reconnecting is checked with Garmin", async () => {
  const t = await setup();
  const send = () =>
    handleGarminWebhook(
      "deregistrations",
      post({ x: [{ userId: "garmin-a" }] }),
      async () => t.deps,
    );
  let row = await t.connect("a");
  assert.equal((await send()).status, 200);
  assert.equal(row.status, "connected", "aviso atrasado da conexão anterior");
  assert.ok(row.refreshTokenEnc);

  t.control.fail = () => new Response(null, { status: 500 });
  assert.equal((await send()).status, 503, "sem resposta da Garmin: para e pede para repetir");
  assert.equal(row.status, "suspended");

  for (const status of [401, 403]) {
    t.control.fail = undefined;
    row = await t.connect("a");
    // 401 no uso e token de renovação recusado: a autorização acabou mesmo.
    t.control.fail = (u) =>
      u.endsWith("/permissions")
        ? new Response(null, { status })
        : /token/.test(u)
          ? Response.json({ error: "invalid_grant" }, { status: 400 })
          : undefined;
    assert.equal((await send()).status, 200);
    assert.deepEqual([row.status, row.refreshTokenEnc], ["disconnected", ""], `Garmin ${status}`);
  }

  t.control.fail = undefined;
  row = await t.connect("a");
  await t.store.requestDisconnect("a");
  assert.equal((await send()).status, 200);
  assert.equal(row.status, "disconnected", "quem pediu para sair não volta");
});

test("every notice is recorded without athlete, content or key", async () => {
  const t = await setup();
  await t.connect("a");
  const notices: object[] = [];
  const answer = (kind: string, body: unknown, save = async (n: object) => void notices.push(n)) =>
    answerGarminWebhook(kind, post(body), async () => t.deps, save);
  assert.equal((await answer("activity-details", { x: [] })).status, 400);
  assert.equal((await answer("permissions", { userId: "garmin-a" })).status, 200);
  assert.equal((await answer("chave-ou-endereco-errado", {})).status, 404);
  assert.deepEqual(
    notices.map((n) => ({ ...n, durationMs: 0 })),
    [
      {
        kind: "activity-details",
        status: 400,
        durationMs: 0,
        handled: 0,
        skipped: { no_data: 1 },
      },
      { kind: "permissions", status: 200, durationMs: 0, handled: 1, skipped: {} },
      { kind: "outro", status: 404, durationMs: 0, handled: 0, skipped: {} },
    ],
  );
  const broken = async () => {
    throw new Error("banco fora do ar");
  };
  assert.equal((await answer("permissions", { userId: "garmin-a" }, broken)).status, 200);
  const crash = await answerGarminWebhook("permissions", post({ userId: "x" }), broken, broken);
  assert.equal(crash.status, 503);
});

test("webhook permissions change trusts Garmin's answer, not the body", async () => {
  const t = await setup();
  const row = await t.connect("a");
  const send = () =>
    handleGarminWebhook(
      "permissions",
      post({ x: [{ userId: "garmin-a", permissions: ["HEALTH_EXPORT"] }] }),
      async () => t.deps,
    );
  t.control.fail = (u) =>
    u.endsWith("/permissions") ? Response.json(["WORKOUT_IMPORT"]) : undefined;
  assert.equal((await send()).status, 200);
  assert.deepEqual(row.permissions, ["WORKOUT_IMPORT"]);
  await assert.rejects(t.sync("a"), GarminNotAllowedError);

  t.control.fail = () => new Response(null, { status: 500 });
  assert.equal((await send()).status, 503, "pede para a Garmin repetir");
  assert.equal(row.status, "suspended");
  t.control.fail = undefined;
  assert.deepEqual(await runGarminMaintenance(t.deps), { done: 1, failed: 0 });
  assert.equal(row.status, "connected");
});

test("webhook activities stores runs only for connected athletes who consented", async () => {
  const t = await setup();
  await t.connect("a");
  await t.connect("b");
  t.consents.set("b", new Set(["workouts"]));
  const run = (userId: string, summaryId: string, activityType = "RUNNING") => ({
    userId,
    summaryId,
    activityType,
    activityId: 1,
    startTimeInSeconds: 1_790_000_000,
    durationInSeconds: 1800,
  });
  const send = (body: unknown) => handleGarminWebhook("activities", post(body), async () => t.deps);
  const body = {
    activities: [
      run("garmin-a", "1"),
      run("garmin-a", "2", "CYCLING"),
      run("garmin-b", "3"),
      run("garmin-desconhecido", "4"),
    ],
  };
  assert.equal((await send(body)).status, 200);
  assert.deepEqual(
    t.saved.map((s) => [s.userId, s.run.summaryId]),
    [["a", "1"]],
  );
  assert.equal(t.calls.length, 0, "não chama a Garmin");
  assert.equal(
    (await send({ activities: [{ userId: "garmin-a", callbackURL: "x" }] })).status,
    400,
  );
  t.control.saveFails = true;
  assert.equal((await send(body)).status, 503, "pede para a Garmin repetir");
  await t.store.suspend("a");
  t.control.saveFails = false;
  assert.equal((await send(body)).status, 200);
  assert.equal(t.saved.length, 1, "suspenso não recebe");
});

test("webhook activity-details needs its own consent", async () => {
  const t = await setup();
  await t.connect("a");
  await t.connect("b");
  t.consents.set("a", new Set(["activities", "activity_details"]));
  const start = 1_790_000_000;
  const entry = (userId: string) => ({
    userId,
    summaryId: "1-detail",
    activityId: 1,
    summary: { activityType: "RUNNING", startTimeInSeconds: start, durationInSeconds: 60 },
    samples: [0, 30, 60].map((s) => ({ startTimeInSeconds: start + s, heartRate: 120 })),
    laps: [],
  });
  const send = (body: unknown) =>
    handleGarminWebhook("activity-details", post(body), async () => t.deps);
  const body = { activityDetails: [entry("garmin-a"), entry("garmin-b"), entry("garmin-x")] };
  assert.equal((await send(body)).status, 200);
  assert.deepEqual(
    t.savedDetails.map((d) => [d.userId, d.startedAt]),
    [["a", new Date(start * 1000).toISOString()]],
  );
  assert.equal((await send({ activityDetails: [{ userId: "garmin-a" }] })).status, 400);
  const { samples: _, laps: __, ...bare } = entry("garmin-a");
  assert.equal((await send({ activityDetails: [bare] })).status, 200, "sem amostras é válido");
  assert.equal(t.savedDetails.length, 1, "e não há o que guardar");
  t.control.saveFails = true;
  assert.equal((await send(body)).status, 503);
});

test("webhook rejects bad input before touching the database", async () => {
  const never = async () => assert.fail("não deveria abrir o banco");
  assert.equal((await handleGarminWebhook("outro", post({}), never)).status, 404);
  for (const bad of ["", "{", "null", "[]", { userId: 1 }, { userid: "x" }])
    assert.equal((await handleGarminWebhook("permissions", post(bad), never)).status, 400);
  const huge = post(JSON.stringify({ userId: "x".repeat(1_000_001) }));
  assert.equal((await handleGarminWebhook("permissions", huge, never)).status, 413);
  assert.deepEqual([...collectGarminUserIds([{ a: { userId: "x" } }, { userId: "x" }])], ["x"]);
});

test("webhook key must match and be long enough", async () => {
  const key = randomBytes(32).toString("base64url");
  assert.equal(await isGarminWebhookKey(key, key), true);
  assert.equal(await isGarminWebhookKey(key, key + "\r\n"), true);
  for (const [given, expected] of [
    ["", undefined],
    ["", ""],
    ["curta", "curta"],
    [key.slice(1), key],
    [key + "x", key],
  ] as const)
    assert.equal(await isGarminWebhookKey(given, expected), false);
});

test("permissions: accepts a list or a single-field object, refuses the rest", async () => {
  const read = (body: unknown) => getGarminPermissions(async () => Response.json(body), "t");
  assert.deepEqual(await read(["A"]), ["A"]);
  assert.deepEqual(await read([]), []);
  assert.deepEqual(await read({ permissions: ["A", "B"] }), ["A", "B"]);
  for (const bad of [{}, null, "A", [1], { a: ["A"], b: ["B"] }, { a: "A" }])
    await assert.rejects(read(bad));
});

test("audit events and errors never carry tokens or secrets", async () => {
  const t = await setup();
  await t.connect("a");
  const logged: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
  const secret = "SEGREDO-NO-CORPO";
  try {
    t.expire("a");
    t.control.fail = () => Response.json({ error: "x", refresh_token: secret }, { status: 500 });
    await handleGarminWebhook("permissions", post({ userId: "garmin-a" }), async () => t.deps);
    await disconnectGarmin(t.deps, "a");
  } finally {
    console.error = original;
  }
  assert.ok(logged.length > 0 && t.events.length > 0);
  const output = JSON.stringify([logged, t.events]);
  assert.ok(!/SEGREDO|segredo-ficticio|garmin-a|v1\./.test(output), output);
});

test("a notice says why something was not used, even when the answer is 200", async () => {
  const t = await setup();
  await t.connect("a");
  await t.connect("b");
  t.consents.set("b", new Set());
  const run = (user: string, summaryId: string, activityType = "RUNNING") => ({
    userId: `garmin-${user}`,
    summaryId,
    activityId: 1,
    activityType,
    startTimeInSeconds: 1_700_000_000,
    durationInSeconds: 1800,
  });
  const tallyOf = async (kind: string, body: unknown) => {
    const notices: { status: number; handled: number; skipped: object }[] = [];
    await answerGarminWebhook(
      kind,
      post(body),
      async () => t.deps,
      async (n) => void notices.push(n),
    );
    const [{ status, handled, skipped }] = notices;
    return { status, handled, skipped };
  };
  const activities = [
    run("a", "1"),
    run("a", "2", "CYCLING"),
    run("b", "3"),
    run("b", "4"),
    run("x", "5"),
  ];
  assert.deepEqual(await tallyOf("activities", { activities }), {
    status: 200,
    handled: 1,
    skipped: { other_sport: 1, not_allowed: 2, unknown_athlete: 1 },
  });
  // A mesma entrega de novo, e uma corrida com problema que não segura as outras.
  t.control.badRun = "8";
  const retry = [run("a", "1"), run("a", "8"), run("a", "9")];
  assert.deepEqual(await tallyOf("activities", { activities: retry }), {
    status: 503,
    handled: 1,
    skipped: { duplicate: 1, error: 1 },
  });
  // "a" só aceitou as corridas, não os detalhes.
  const detail = (user: string, samples: object[]) => ({
    userId: `garmin-${user}`,
    summary: run(user, "1"),
    samples,
  });
  const samples = [0, 5].map((s) => ({ startTimeInSeconds: 1_700_000_000 + s, heartRate: 120 }));
  const activityDetails = [detail("a", samples), detail("a", []), detail("x", samples)];
  assert.deepEqual(await tallyOf("activity-details", { activityDetails }), {
    status: 200,
    handled: 0,
    skipped: { unusable: 1, not_allowed: 1, unknown_athlete: 1 },
  });
  t.consents.set("a", new Set(["activities", "activity_details"]));
  assert.equal((await tallyOf("activity-details", { activityDetails })).handled, 1);
  assert.deepEqual(await tallyOf("deregistrations", { userId: "garmin-x" }), {
    status: 200,
    handled: 0,
    skipped: { unknown_athlete: 1 },
  });
  t.control.saveFails = true;
  assert.deepEqual(await tallyOf("activities", { activities: [run("a", "6")] }), {
    status: 503,
    handled: 0,
    skipped: { error: 1 },
  });
});
