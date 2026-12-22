// Run with: node --test tests/unit
import { test } from "node:test";
import assert from "node:assert/strict";
import { isPlanLockedForAthlete } from "../../src/lib/athlete-plan-lock.ts";

const base = { viewerId: "atleta", hasStaffAccess: false };

test("athlete with a coach cannot edit the plan", () => {
  assert.equal(
    isPlanLockedForAthlete({ ...base, student: { user_id: "atleta", coach_id: "coach" } }),
    true,
  );
});

test("self-service runner (no coach) keeps editing, as today", () => {
  assert.equal(
    isPlanLockedForAthlete({ ...base, student: { user_id: "atleta", coach_id: null } }),
    false,
  );
});

test("coach, and athlete who is also staff, are never locked", () => {
  const student = { user_id: "atleta", coach_id: "coach" };
  assert.equal(
    isPlanLockedForAthlete({ student, viewerId: "coach", hasStaffAccess: false }),
    false,
  );
  assert.equal(isPlanLockedForAthlete({ ...base, student, hasStaffAccess: true }), false);
  assert.equal(
    isPlanLockedForAthlete({ ...base, student: { user_id: "atleta", coach_id: "atleta" } }),
    false,
  );
});

test("student without login never locks the staff member viewing it", () => {
  assert.equal(
    isPlanLockedForAthlete({ ...base, student: { user_id: null, coach_id: "coach" } }),
    false,
  );
});
