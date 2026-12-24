import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import type { CalendarWorkout } from "../../src/lib/training-calendar.ts";
import {
  criteriaSchema,
  DEFAULT_CRITERIA,
  matchRuns,
  outcomeOf,
  type Prescribed,
} from "../../src/lib/training-match.ts";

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
const { compareIntensity, comparePace, plannedZones } =
  await import("../../src/lib/training-compare.ts");

const workout = (items: CalendarWorkout["sections"][number]["items"]): CalendarWorkout => ({
  code: "T1",
  type: "Rodagem",
  zones: [],
  sections: [{ name: "main", items }],
});
const min = (value: number, zone: "Z1" | "Z2" | "Z4") =>
  ({ kind: "single", value, unit: "min", zone }) as const;

test("average pace is compared with the coach's tolerance", () => {
  const run = (durationSeconds: number, distanceMeters: number | null) => ({
    durationSeconds,
    distanceMeters,
  });
  const planned = { minutes: 30, meters: 5000 }; // 6:00/km
  assert.deepEqual(comparePace(planned, run(1850, 5000), 15), {
    planned: 360,
    done: 370,
    verdict: "on",
  });
  assert.equal(comparePace(planned, run(1850, 5000), 5)?.verdict, "slower");
  assert.equal(comparePace(planned, run(1700, 5000), 15)?.verdict, "faster");
  assert.equal(comparePace(planned, run(1875, 5000), 15)?.verdict, "on", "o limite vale");
  assert.equal(comparePace(planned, run(1800, null), 15), null, "sem distância não há ritmo");
  assert.equal(comparePace({ minutes: 30, meters: null }, run(1800, 5000), 15), null);
});

test("planned zones come from the steps, repeats included", () => {
  const zones = plannedZones(
    workout([
      min(10, "Z1"),
      { kind: "intervals", reps: 5, on: min(2, "Z4"), off: min(2, "Z1") },
      min(10, "Z2"),
    ]),
    300,
  );
  assert.deepEqual(
    zones?.map((z) => [z.id, z.seconds, z.percent]),
    [
      ["Z1", 1200, 50],
      ["Z2", 600, 25],
      ["Z3", 0, 0],
      ["Z4", 600, 25],
      ["Z5", 0, 0],
    ],
  );
  assert.equal(plannedZones(workout([min(10, "Z1")]), 0), null, "sem avaliação");
  assert.equal(plannedZones(undefined, 300), null, "planilha sem etapas");
  assert.equal(plannedZones(workout([{ kind: "test", meters: 3000, label: "3 km" }]), 300), null);
});

test("intensity compares the easy share, and is silent without data", () => {
  const share = (easy: number) => [
    { id: "Z1", seconds: easy, percent: easy },
    { id: "Z4", seconds: 100 - easy, percent: 100 - easy },
  ];
  assert.deepEqual(compareIntensity(share(80), share(70)), {
    plannedEasy: 80,
    doneEasy: 70,
    verdict: "on",
  });
  assert.equal(compareIntensity(share(80), share(69))?.verdict, "harder");
  assert.equal(compareIntensity(share(80), share(95))?.verdict, "easier");
  assert.equal(compareIntensity(null, share(50)), null);
  assert.equal(compareIntensity(share(80), []), null);
});

test("each company's criteria change the status and the automatic link", () => {
  const item: Prescribed = {
    ref: "cal:a",
    planKey: null,
    date: "2026-12-21",
    from: null,
    name: "Rodagem",
    minutes: 60,
    meters: 10000,
    measure: "time",
    completed: false,
    source: "calendar",
  };
  const run = {
    id: "1",
    date: "2026-12-21",
    durationSeconds: 45 * 60, // 75%
    distanceMeters: 7500,
    avgHeartRate: null,
    manual: false,
  };
  const linked = [{ ...run, ref: "cal:a" }];
  const status = (donePercent: number) =>
    outcomeOf(item, linked, "2026-12-25", null, { ...DEFAULT_CRITERIA, donePercent }).status;
  assert.deepEqual([status(80), status(75), status(70)], ["partial", "done", "done"]);
  const created = (matchMin: number) =>
    matchRuns([item], [run], [], { ...DEFAULT_CRITERIA, matchMin }).created.length;
  assert.deepEqual([created(50), created(75), created(80)], [1, 1, 0]);
  assert.ok(criteriaSchema.safeParse(DEFAULT_CRITERIA).success);
  assert.ok(!criteriaSchema.safeParse({ ...DEFAULT_CRITERIA, donePercent: 20 }).success);
});
