// Run with: node --test tests/unit
// Fase 1 da integração Garmin. Somente dados sintéticos; nenhuma rede ou banco.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  decryptGarminSecret,
  encryptGarminSecret,
  garminCodeChallenge,
  hashGarminToken,
  loadGarminKeyring,
  needsGarminReencryption,
  randomGarminToken,
} from "../../src/lib/garmin-crypto.server.ts";
import { allowedGarminPurposes, garminConsentSigner } from "../../src/lib/garmin-consent.ts";
import { GARMIN_REDIRECT_URI } from "../../src/lib/garmin-feature.ts";
import { createGarminMock } from "../support/garmin-mock.ts";

const key = () => randomBytes(32).toString("base64");
const ctx = { userId: "atleta-ficticio-a", field: "access_token" } as const;

test("crypto: round-trips, and never repeats the same ciphertext", async () => {
  const ring = await loadGarminKeyring(`1:${key()}`);
  const a = await encryptGarminSecret(ring, "token-ficticio-ç", ctx);
  const b = await encryptGarminSecret(ring, "token-ficticio-ç", ctx);
  assert.notEqual(a, b);
  assert.match(a, /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.equal(await decryptGarminSecret(ring, a, ctx), "token-ficticio-ç");
});

test("crypto: rejects another user, another field, tampering, wrong key and plaintext", async () => {
  const ring = await loadGarminKeyring(`1:${key()}`);
  const sealed = await encryptGarminSecret(ring, "token-ficticio", ctx);
  const [v, iv, body] = sealed.split(".");
  const tampered = [v, iv, (body[0] === "A" ? "B" : "A") + body.slice(1)].join(".");
  const generic = /^Error: Não foi possível decifrar o dado Garmin\.$/;
  await assert.rejects(decryptGarminSecret(ring, sealed, { ...ctx, userId: "outro" }), generic);
  await assert.rejects(
    decryptGarminSecret(ring, sealed, { ...ctx, field: "refresh_token" }),
    generic,
  );
  await assert.rejects(decryptGarminSecret(ring, tampered, ctx), generic);
  await assert.rejects(decryptGarminSecret(ring, "token-em-texto-puro", ctx), generic);
  await assert.rejects(
    decryptGarminSecret(await loadGarminKeyring(`1:${key()}`), sealed, ctx),
    generic,
  );
});

test("crypto: rotation decrypts old values and encrypts with the newest key", async () => {
  const oldKey = key();
  const sealed = await encryptGarminSecret(await loadGarminKeyring(`1:${oldKey}`), "token", ctx);
  const ring = await loadGarminKeyring(`2:${key()},1:${oldKey}`);
  assert.equal(await decryptGarminSecret(ring, sealed, ctx), "token");
  assert.equal(needsGarminReencryption(ring, sealed), true);
  const fresh = await encryptGarminSecret(ring, "token", ctx);
  assert.ok(fresh.startsWith("v2."));
  assert.equal(needsGarminReencryption(ring, fresh), false);
});

test("crypto: bad key configuration fails closed without echoing the secret", async () => {
  const short = randomBytes(16).toString("base64");
  for (const bad of [
    undefined,
    "",
    "abc",
    short,
    `1:${short}`,
    `0:${key()}`,
    `1:${key()},1:${key()}`,
  ]) {
    await assert.rejects(loadGarminKeyring(bad), (e: Error) => {
      assert.match(e.message, /GARMIN_TOKEN_KEYS/);
      if (bad) assert.ok(!e.message.includes(bad));
      return true;
    });
  }
});

test("PKCE: matches the RFC 7636 example and the allowed verifier shape", async () => {
  assert.equal(
    await garminCodeChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
    "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
  );
  const seen = new Set(Array.from({ length: 50 }, randomGarminToken));
  assert.equal(seen.size, 50);
  for (const v of seen) assert.match(v, /^[A-Za-z0-9_-]{43}$/);
  assert.match(await hashGarminToken("x"), /^[0-9a-f]{64}$/);
});

test("consent: needs an active connection, Garmin permission AND 8020Pace consent", () => {
  const permissions = ["ACTIVITY_EXPORT", "WORKOUT_IMPORT"];
  const consents = [
    { purpose: "activities", revokedAt: null },
    { purpose: "health", revokedAt: null }, // sem permissão na Garmin
    { purpose: "workouts", revokedAt: "2026-01-01T00:00:00Z" }, // revogado
  ] as const;
  const base = { connectionStatus: "connected", permissions, consents } as const;
  assert.deepEqual(allowedGarminPurposes(base), ["activities"]);
  assert.deepEqual(allowedGarminPurposes({ ...base, connectionStatus: "suspended" }), []);
  assert.deepEqual(allowedGarminPurposes({ ...base, connectionStatus: "disconnected" }), []);
  assert.deepEqual(allowedGarminPurposes({ ...base, consents: [] }), []);
});

test("consent: minors need a guardian and an unknown age is never treated as adult", () => {
  assert.equal(garminConsentSigner("2008-12-21", "2026-12-21"), "athlete"); // faz 18 hoje
  assert.equal(garminConsentSigner("2008-12-22", "2026-12-21"), "guardian"); // amanhã
  for (const bad of [null, "", "21/12/2000", "2000-02-31", "2030-01-01"])
    assert.equal(garminConsentSigner(bad, "2026-12-21"), "unknown");
});

test("mock: full synthetic OAuth journey, refresh rotation and disconnect", async () => {
  const garmin = createGarminMock({
    clientId: "cliente-ficticio",
    clientSecret: "segredo-ficticio",
    redirectUri: GARMIN_REDIRECT_URI,
  });
  const verifier = randomGarminToken();
  const state = randomGarminToken();
  const authorize = new URL("https://connect.garmin.com/oauth2Confirm");
  authorize.search = new URLSearchParams({
    response_type: "code",
    client_id: "cliente-ficticio",
    redirect_uri: GARMIN_REDIRECT_URI,
    state,
    code_challenge: await garminCodeChallenge(verifier),
    code_challenge_method: "S256",
  }).toString();
  const athlete = { userId: "garmin-ficticio-1", permissions: ["ACTIVITY_EXPORT"] };

  const post = (body: Record<string, string>) =>
    garmin.fetch("https://connectapi.garmin.com/di-oauth2-service/oauth/token", {
      method: "POST",
      body: new URLSearchParams({
        client_id: "cliente-ficticio",
        client_secret: "segredo-ficticio",
        redirect_uri: GARMIN_REDIRECT_URI,
        ...body,
      }),
    });
  const exchange = (code: string, code_verifier: string) =>
    post({ grant_type: "authorization_code", code, code_verifier });

  const wrong = garmin.approve(authorize.href, athlete).searchParams.get("code")!;
  assert.equal((await exchange(wrong, randomGarminToken())).status, 400);

  const back = garmin.approve(authorize.href, athlete);
  assert.equal(back.searchParams.get("state"), state);
  const code = back.searchParams.get("code")!;
  const first = await (await exchange(code, verifier)).json();
  assert.equal((await exchange(code, verifier)).status, 400, "code is single use");

  const refresh = (refresh_token: string) => post({ grant_type: "refresh_token", refresh_token });
  const second = await (await refresh(first.refresh_token)).json();
  assert.notEqual(second.refresh_token, first.refresh_token);
  assert.equal((await refresh(first.refresh_token)).status, 400, "old refresh token is dead");

  const user = "https://apis.garmin.com/wellness-api/rest/user";
  const headers = { Authorization: `Bearer ${second.access_token}` };
  assert.deepEqual(await (await garmin.fetch(`${user}/id`, { headers })).json(), {
    userId: athlete.userId,
  });
  assert.deepEqual(await (await garmin.fetch(`${user}/permissions`, { headers })).json(), [
    "ACTIVITY_EXPORT",
  ]);
  await garmin.fetch(`${user}/registration`, { method: "DELETE", headers });
  assert.equal((await garmin.fetch(`${user}/id`, { headers })).status, 401);
  await assert.rejects(garmin.fetch(`${user}/inventado`, { headers }), /não documentada/);
});
