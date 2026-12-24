// Run with: node --test tests/unit
// Crédito da Garmin e proteção contra o mesmo treino enviado por dois caminhos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { garminCredit, garminDevice } from "../../src/lib/garmin-activities.ts";
import { garminWorkoutKey, planKeyOfSource, sentElsewhere } from "../../src/lib/garmin-workout.ts";

// Os catálogos importam uns aos outros sem extensão.
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (e) {
      if (specifier.startsWith(".")) return next(`${specifier}.ts`, context);
      throw e;
    }
  },
});
const { planToCalendar } = await import("../../src/lib/training-calendar.ts");

test("credit: Garmin plus model, never doubled, and Garmin alone when unknown", () => {
  assert.equal(garminDevice("Garmin Forerunner 265"), "Garmin Forerunner 265");
  assert.equal(garminDevice("fenix 7"), "Garmin fenix 7");
  for (const none of [null, undefined, ""]) assert.equal(garminDevice(none), "Garmin");
  assert.equal(garminCredit([]), "Garmin");
  assert.equal(garminCredit([null, "fenix 7", "Garmin fenix 7"]), "Garmin fenix 7");
  assert.equal(garminCredit(["fenix 7", "Forerunner 55"]), "Garmin fenix 7, Garmin Forerunner 55");
});

test("duplicate: every applied plan workout maps back to its plan key", () => {
  const { days } = planToCalendar({
    planType: "10km",
    level: 1,
    phase: 1,
    weekDays: ["SEG", "QUA", "SEX", "DOM"],
    start: "2027-01-04",
    overrides: {},
  });
  assert.ok(days.length > 0);
  for (const d of days)
    assert.equal(planKeyOfSource(d.source), garminWorkoutKey("10km", d.workout.code));
  assert.equal(planKeyOfSource("10km:1:1:2027-01-04:1:T02#2"), "10km:T02");
  for (const none of [null, "", "lib:1"]) assert.equal(planKeyOfSource(none), null);
});

test("duplicate: same day and same workout only", () => {
  const sent = [{ date: "2027-01-06", key: "10km:T02", hash: "h1" }];
  const mine = { date: "2027-01-06", key: "10km:T02", hash: "editado" };
  assert.equal(sentElsewhere(mine, sent), true);
  assert.equal(sentElsewhere({ ...mine, key: null, hash: "h1" }, sent), true);
  assert.equal(sentElsewhere({ ...mine, date: "2027-01-07" }, sent), false);
  assert.equal(sentElsewhere({ ...mine, key: "10km:T03" }, sent), false);
  // Sem origem e sem conteúdo, nada se parece com nada.
  assert.equal(sentElsewhere({ ...mine, key: null, hash: "" }, [{ ...sent[0], hash: "" }]), false);
});
