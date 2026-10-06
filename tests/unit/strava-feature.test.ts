// Run with: node --test tests/unit
// Pure-logic tests for the central Strava connection kill-switch. No
// Supabase/DB/TanStack Start runtime involved — see strava.functions.ts and
// integracoes.strava.callback.tsx for how the real server functions and the
// callback route use assertStravaConnectionEnabled()/STRAVA_CONNECTION_ENABLED.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  STRAVA_CONNECTION_ENABLED,
  STRAVA_CONNECTION_DISABLED_MESSAGE,
  assertStravaConnectionEnabled,
} from "../../src/lib/strava-feature.ts";

test("STRAVA_CONNECTION_ENABLED is off — new/reconnections must stay hidden and blocked", () => {
  assert.equal(STRAVA_CONNECTION_ENABLED, false);
});

test("assertStravaConnectionEnabled throws a controlled 503 Response while disabled", async () => {
  assert.throws(() => assertStravaConnectionEnabled(), (err: unknown) => {
    assert.ok(err instanceof Response, "must throw a Response, not a plain Error");
    assert.equal(err.status, 503);
    return true;
  });

  // The exact controlled message the user/caller sees — never a raw/technical error.
  let caught: Response | null = null;
  try {
    assertStravaConnectionEnabled();
  } catch (e) {
    caught = e as Response;
  }
  assert.ok(caught);
  assert.equal(await caught!.text(), STRAVA_CONNECTION_DISABLED_MESSAGE);
});

test("the controlled message never mentions tokens, credentials, or internal error details", () => {
  const lower = STRAVA_CONNECTION_DISABLED_MESSAGE.toLowerCase();
  for (const forbidden of ["token", "secret", "client_id", "erro interno", "exception"]) {
    assert.ok(!lower.includes(forbidden), `message must not leak "${forbidden}"`);
  }
});
