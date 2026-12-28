// Run with: node --test tests/unit
// Reconhecer corridas no aviso e juntar com a planilha. Dados sintéticos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { collectGarminRuns, runDays } from "../../src/lib/garmin-activities.ts";

// Valores de exemplo do próprio wellness-api.json.
export const activity = {
  userId: "garmin-a",
  summaryId: "x153a9f3-5a9478d4-6",
  activityId: 5001968355,
  activityType: "RUNNING",
  durationInSeconds: 1789,
  startTimeInSeconds: 1512234126,
  startTimeOffsetInSeconds: -25200,
  averageHeartRateInBeatsPerMinute: 144,
  distanceInMeters: 1976.83,
  maxHeartRateInBeatsPerMinute: 159,
  maxSpeedInMetersPerSecond: 4.152,
  averageRunCadenceInStepsPerMinute: 84.0,
  totalElevationGainInMeters: 0,
  steps: -1,
  activeKilocalories: 367,
  deviceName: "forerunner935",
  activityName: "Cidade Corrida",
  startingLatitudeInDegree: 51.05,
};

test("runs are found under any envelope, without location", () => {
  for (const body of [{ activities: [activity] }, [activity], { a: { b: [activity] } }]) {
    const { found, runs } = collectGarminRuns(body);
    assert.equal(found, 1);
    assert.deepEqual(runs, [
      {
        garminUserId: "garmin-a",
        summaryId: "x153a9f3-5a9478d4-6",
        activityId: 5001968355,
        isParent: false,
        parentSummaryId: null,
        type: "RUNNING",
        startedAt: "2017-12-02T17:02:06.000Z",
        localDate: "2017-12-02",
        utcOffset: -25200,
        durationSeconds: 1789,
        distanceMeters: 1976.83,
        avgHeartRate: 144,
        manual: false,
        extras: {
          maxHeartRate: 159,
          maxSpeed: 4.152,
          avgCadence: 84,
          maxCadence: null,
          elevationGain: 0,
          elevationLoss: null,
          calories: 367,
          steps: null,
          device: "forerunner935",
        },
      },
    ]);
  }
});

test("a composite activity keeps how its parts relate", () => {
  const { runs } = collectGarminRuns([
    { ...activity, summaryId: "p", isParent: true },
    { ...activity, summaryId: "c", parentSummaryId: "p" },
    { ...activity, summaryId: "x", parentSummaryId: "x", activityId: 2 ** 60 },
  ]);
  assert.deepEqual(
    runs.map((r) => [r.summaryId, r.isParent, r.parentSummaryId, r.activityId]),
    [
      ["p", true, null, 5001968355],
      ["c", false, "p", 5001968355],
      ["x", false, null, null],
    ],
  );
});

test("a late run counts on the watch's day, not the UTC day", () => {
  const start = Date.parse("2026-12-24T01:30:00Z") / 1000;
  const late = { ...activity, startTimeInSeconds: start, startTimeOffsetInSeconds: -10800 };
  assert.equal(collectGarminRuns([late]).runs[0].localDate, "2026-12-23");
});

test("other sports count as found but are not kept; health summaries and pings are ignored", () => {
  assert.deepEqual(collectGarminRuns([{ ...activity, activityType: "CYCLING" }]), {
    found: 1,
    runs: [],
  });
  const { activityId: _, ...summary } = activity;
  for (const body of [[summary], { activities: [{ userId: "x", callbackURL: "https://x" }] }, null])
    assert.equal(collectGarminRuns(body).found, 0);
});

test("plan and runs meet by date; the plan stops at the current cycle", () => {
  const weeks = [
    {
      weekNum: 1,
      sessions: [
        { dayCode: "TER", workoutType: "Progressivo", planned: { minutes: 35, meters: 6100 } },
        { dayCode: "QUI", workoutType: "Corrida Rápida" },
        { dayCode: "SAB", workoutType: "Longão" },
      ],
    },
  ];
  const run = (id: string, date: string) => ({
    id,
    date,
    durationSeconds: 1800,
    distanceMeters: 5000,
    avgHeartRate: null,
    manual: false,
  });
  // Quinta, 24/12/2026. Plano iniciado na quarta: a terça anterior não conta.
  const runs = [run("a", "2026-12-24"), run("b", "2026-12-20")];
  const summary = (start: string | null) =>
    runDays(weeks, runs, start, "2026-12-24").map((d) => [
      d.date,
      d.planned?.type ?? null,
      d.runs.length,
    ]);
  assert.deepEqual(summary("2026-12-23"), [
    ["2026-12-24", "Corrida Rápida", 1],
    ["2026-12-20", null, 1],
  ]);
  assert.deepEqual(summary("2026-12-21"), [
    ["2026-12-24", "Corrida Rápida", 1],
    ["2026-12-22", "Progressivo", 0],
    ["2026-12-20", null, 1],
  ]);
  assert.deepEqual(summary(null), [
    ["2026-12-24", null, 1],
    ["2026-12-20", null, 1],
  ]);
});
