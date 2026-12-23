import assert from "node:assert/strict";
import { test } from "node:test";
import {
  nextPlanStart,
  phaseToSave,
  planCount,
  releasedPhase,
} from "../../src/lib/plan-phase-release.ts";

test("só o plano atual está liberado; sem informação válida, o primeiro", () => {
  assert.equal(releasedPhase({ currentPhase: 2 }, "10km"), 2);
  for (const bad of [null, {}, { currentPhase: 0 }, { currentPhase: "3" }, { currentPhase: 5 }])
    assert.equal(releasedPhase(bad, "10km"), 1);
  assert.equal(releasedPhase({ currentPhase: 5 }, "21km"), 5);
  assert.deepEqual(["5km", "10km", "21km", "42km"].map(planCount), [4, 4, 5, 5]);
});

test("o atleta não pula nem volta plano ao salvar; o treinador escolhe", () => {
  const base = { payload: { currentPhase: 2 }, planType: "10km" };
  assert.equal(phaseToSave({ ...base, isAthlete: true, requested: 4 }), 2);
  assert.equal(phaseToSave({ ...base, isAthlete: true, requested: 1 }), 2);
  assert.equal(phaseToSave({ ...base, isAthlete: false, requested: 4 }), 4);
  assert.equal(phaseToSave({ isAthlete: true, payload: null, planType: "5km", requested: 3 }), 1);
});

test("o plano novo começa na segunda", () => {
  assert.equal(nextPlanStart("2026-12-21"), "2026-12-21");
  assert.equal(nextPlanStart("2026-12-22"), "2026-12-28");
  assert.equal(nextPlanStart("2026-12-27"), "2026-12-28");
  assert.equal(nextPlanStart("2026-12-30"), "2027-01-04");
});
