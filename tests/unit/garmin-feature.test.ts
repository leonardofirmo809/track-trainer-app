// Run with: node --test tests/unit
// Fase 0 da integração Garmin: callback reservado e inerte + logo pública.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  GARMIN_CONNECTION_ENABLED,
  GARMIN_REDIRECT_URI,
  GARMIN_UNAVAILABLE_PATH,
  garminOutcomeResponse,
  garminUnavailableResponse,
  isGarminCallbackOpen,
  isGarminEnabledFor,
} from "../../src/lib/garmin-feature.ts";

test("Garmin connection is off", () => {
  assert.equal(GARMIN_CONNECTION_ENABLED, false);
});

test("redirect URI is exactly the one registered in the Garmin portal", () => {
  assert.equal(GARMIN_REDIRECT_URI, "https://app.8020pace.com.br/api/integrations/garmin/callback");
});

test("disabled callback redirects to the notice without query params or caching", () => {
  const res = garminUnavailableResponse();
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), GARMIN_UNAVAILABLE_PATH);
  assert.ok(!GARMIN_UNAVAILABLE_PATH.includes("?"));
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  assert.equal(res.headers.get("set-cookie"), null);
});

test("without the flag, only listed test users are enabled", () => {
  for (const empty of [undefined, "", " , "]) {
    assert.equal(isGarminEnabledFor("a", empty), false);
    assert.equal(isGarminEnabledFor("", empty), false);
    assert.equal(isGarminCallbackOpen(empty), false);
  }
  assert.equal(isGarminEnabledFor("a", "b, a"), true);
  assert.equal(isGarminEnabledFor("a", "ab"), false);
  assert.equal(isGarminCallbackOpen("b"), true);
});

test("callback checks the switch before touching request, secrets or database", () => {
  const src = readFileSync(
    new URL("../../src/routes/api/integrations.garmin.callback.ts", import.meta.url),
    "utf8",
  );
  const handler = src.slice(src.indexOf("GET:"));
  const gate = handler.indexOf("if (!isGarminCallbackOpen(testUsers))");
  assert.ok(gate > 0);
  for (const use of ["request.url", "getCookie(", "loadGarminConfig(", "supabaseAdmin"])
    assert.ok(handler.indexOf(use) > gate, `"${use}" must come after the switch`);
});

test("outcome redirect clears the cookie and is not cached", () => {
  const res = garminOutcomeResponse("em-uso");
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), "/minha-conta?garmin=em-uso");
  assert.match(res.headers.get("set-cookie") ?? "", /^__Secure-garmin_oauth=;.*Max-Age=0/);
  assert.equal(res.headers.get("cache-control"), "no-store");
});

test("public logo is a PNG of exactly 300x300", () => {
  const png = readFileSync(new URL("../../public/brand/8020pace-logo-300.png", import.meta.url));
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(png.readUInt32BE(16), 300);
  assert.equal(png.readUInt32BE(20), 300);
});
