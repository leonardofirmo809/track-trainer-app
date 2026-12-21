// Run with: node --test tests/unit
// Fase 0 da integração Garmin: callback reservado e inerte + logo pública.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  GARMIN_CONNECTION_ENABLED,
  GARMIN_REDIRECT_URI,
  GARMIN_UNAVAILABLE_PATH,
  garminUnavailableResponse,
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

test("callback route file never touches the request, database or network", () => {
  const src = readFileSync(
    new URL("../../src/routes/api/integrations.garmin.callback.ts", import.meta.url),
    "utf8",
  );
  for (const forbidden of ["request", "supabase", "fetch(", "process.env", "console."]) {
    assert.ok(!src.includes(forbidden), `route must not reference "${forbidden}"`);
  }
});

test("public logo is a PNG of exactly 300x300", () => {
  const png = readFileSync(new URL("../../public/brand/8020pace-logo-300.png", import.meta.url));
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(png.readUInt32BE(16), 300);
  assert.equal(png.readUInt32BE(20), 300);
});
