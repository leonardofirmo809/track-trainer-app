// Run with: node --test tests/unit
// Fluxo de conexão Garmin de ponta a ponta com a Garmin simulada. Sem rede ou banco.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { decryptGarminSecret } from "../../src/lib/garmin-crypto.server.ts";
import { GARMIN_REDIRECT_URI } from "../../src/lib/garmin-feature.ts";
import {
  finishGarminOAuth,
  loadGarminConfig,
  startGarminOAuth,
  type GarminDeps,
} from "../../src/lib/garmin-oauth.server.ts";
import { createGarminMemoryStore } from "../support/garmin-memory-store.ts";
import { createGarminMock } from "../support/garmin-mock.ts";

const env = {
  GARMIN_CLIENT_ID: "cliente-ficticio",
  GARMIN_CLIENT_SECRET: "segredo-ficticio",
  GARMIN_TOKEN_KEYS: `1:${randomBytes(32).toString("base64")}`,
};
const ATHLETE = { userId: "garmin-1", permissions: ["ACTIVITY_EXPORT"] };
const everyone = () => true;

async function setup(fetchOverride?: GarminDeps["fetch"]) {
  const garmin = createGarminMock({
    clientId: env.GARMIN_CLIENT_ID,
    clientSecret: env.GARMIN_CLIENT_SECRET,
    redirectUri: GARMIN_REDIRECT_URI,
  });
  const memory = createGarminMemoryStore();
  const deps = {
    config: await loadGarminConfig(env),
    store: memory.store,
    fetch: fetchOverride ?? garmin.fetch,
  };
  return { garmin, deps, ...memory };
}

test("connects and stores only encrypted tokens", async () => {
  const { garmin, deps, states, connections } = await setup();
  const { url, browserToken } = await startGarminOAuth(deps, "atleta-a");
  const saved = JSON.stringify([...states.values()]);
  assert.ok(!saved.includes(new URL(url).searchParams.get("state")!));
  assert.ok(!saved.includes(browserToken));
  assert.ok(!url.includes(env.GARMIN_CLIENT_SECRET) && !url.includes(browserToken));

  const before = Date.now();
  const params = garmin.approve(url, ATHLETE).searchParams;
  assert.equal(await finishGarminOAuth(deps, { params, browserToken }, everyone), "conectado");

  const row = connections.get("atleta-a")!;
  assert.equal(row.garminUserId, "garmin-1");
  assert.deepEqual(row.permissions, ["ACTIVITY_EXPORT"]);
  assert.match(row.accessTokenEnc, /^v1\./);
  const lifetime = Date.parse(row.accessExpiresAt) - before;
  assert.ok(lifetime >= 86_400_000 && lifetime < 86_410_000);
  const access = await decryptGarminSecret(deps.config.ring, row.accessTokenEnc, {
    userId: "atleta-a",
    field: "access_token",
  });
  const res = await garmin.fetch("https://apis.garmin.com/wellness-api/rest/user/id", {
    headers: { Authorization: `Bearer ${access}` },
  });
  assert.deepEqual(await res.json(), { userId: "garmin-1" });

  assert.equal(
    await finishGarminOAuth(deps, { params, browserToken }, everyone),
    "expirado",
    "o retorno não pode ser repetido",
  );
});

test("another browser cannot finish the connection, and does not burn the attempt", async () => {
  const { garmin, deps, connections } = await setup();
  const { url, browserToken } = await startGarminOAuth(deps, "atleta-a");
  const other = await startGarminOAuth(deps, "atleta-b");
  const params = garmin.approve(url, ATHLETE).searchParams;
  for (const wrong of [undefined, "", other.browserToken])
    assert.equal(
      await finishGarminOAuth(deps, { params, browserToken: wrong }, everyone),
      "expirado",
    );
  assert.equal(connections.size, 0);
  assert.equal(await finishGarminOAuth(deps, { params, browserToken }, everyone), "conectado");
});

test("missing state, refusal and a disabled user never reach Garmin", async () => {
  const { deps } = await setup(async () => assert.fail("não deveria chamar a Garmin"));
  assert.equal(
    await finishGarminOAuth(
      deps,
      { params: new URLSearchParams({ code: "x" }), browserToken: "y" },
      everyone,
    ),
    "expirado",
  );
  const back = async (extra: Record<string, string>, enabled: () => boolean) => {
    const { url, browserToken } = await startGarminOAuth(deps, "atleta-a");
    const state = new URL(url).searchParams.get("state")!;
    const params = new URLSearchParams({ state, ...extra });
    return finishGarminOAuth(deps, { params, browserToken }, enabled);
  };
  assert.equal(await back({ error: "access_denied" }, everyone), "recusado");
  assert.equal(await back({ code: "x" }, () => false), "erro");
});

test("a Garmin account already used by another athlete is refused, keeping the first", async () => {
  const { garmin, deps, connections } = await setup();
  const connect = async (user: string) => {
    const { url, browserToken } = await startGarminOAuth(deps, user);
    const params = garmin.approve(url, ATHLETE).searchParams;
    return finishGarminOAuth(deps, { params, browserToken }, everyone);
  };
  assert.equal(await connect("atleta-a"), "conectado");
  assert.equal(await connect("atleta-b"), "em-uso");
  assert.deepEqual([...connections.keys()], ["atleta-a"]);
});

test("Garmin failures save nothing and never leak the response body", async () => {
  const body = { access_token: "TOKEN-VAZADO" };
  const ok = { ...body, refresh_token: "r", expires_in: 60 };
  const cases: Array<[string, GarminDeps["fetch"]]> = [
    ["token respondeu 401", async () => Response.json(body, { status: 401 })],
    ["sem resposta válida em token", async () => Response.json(body)],
    ["sem resposta válida em token", async () => new Response("<html>TOKEN-VAZADO")],
    ["sem resposta válida em id", async (u) => Response.json(u.endsWith("/token") ? ok : [])],
    [
      "sem resposta válida em permissions",
      async (u) =>
        Response.json(
          u.endsWith("/token") ? ok : u.endsWith("/id") ? { userId: "g" } : { error: 1 },
        ),
    ],
  ];
  for (const [message, fetch] of cases) {
    const { deps, connections } = await setup(fetch);
    const { url, browserToken } = await startGarminOAuth(deps, "atleta-a");
    const params = new URLSearchParams({
      state: new URL(url).searchParams.get("state")!,
      code: "CODIGO",
    });
    await assert.rejects(
      finishGarminOAuth(deps, { params, browserToken }, everyone),
      (e: Error) => {
        assert.ok(e.message.includes(message), e.message);
        assert.ok(!/VAZADO|CODIGO/.test(e.message));
        return true;
      },
    );
    assert.equal(connections.size, 0);
  }
});

test("a failed connection records step and status; right after leaving, asks to wait", async () => {
  const { garmin, deps, events, connections } = await setup();
  const attempt = async (fetch: GarminDeps["fetch"]) => {
    const { url, browserToken } = await startGarminOAuth(deps, "atleta-a");
    const params = garmin.approve(url, ATHLETE).searchParams;
    return finishGarminOAuth({ ...deps, fetch }, { params, browserToken }, everyone);
  };
  const down: GarminDeps["fetch"] = async () => new Response(null, { status: 409 });
  await assert.rejects(attempt(down));
  assert.deepEqual(events.at(-1), {
    userId: "atleta-a",
    event: "connect_failed",
    source: "athlete",
    step: "token",
    httpStatus: 409,
  });

  assert.equal(await attempt(deps.fetch), "conectado");
  const row = connections.get("atleta-a")!;
  Object.assign(row, { status: "disconnected", disconnectedAt: new Date().toISOString() });
  assert.equal(await attempt(down), "aguarde");
  row.disconnectedAt = new Date(Date.now() - 11 * 60_000).toISOString();
  await assert.rejects(attempt(down));
});

test("missing credentials fail closed", async () => {
  for (const name of Object.keys(env))
    await assert.rejects(loadGarminConfig({ ...env, [name]: "" }), new RegExp("GARMIN_"));
});
