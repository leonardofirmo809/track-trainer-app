// Run with: node --test tests/unit
// Voltas, curvas e zonas a partir das amostras. Dados sintéticos.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  collectGarminRunDetails,
  timeInZones,
  type RunDetails,
} from "../../src/lib/garmin-run-details.ts";

const START = 1_790_000_000;
/** 10 min a 3 m/s com 140 bpm, depois 5 min a 4 m/s com 170 bpm, uma amostra por segundo. */
const samples = Array.from({ length: 901 }, (_, t) => ({
  startTimeInSeconds: START + t,
  latitudeInDegree: -22.9,
  longitudeInDegree: -43.2,
  heartRate: t < 600 ? 140 : 170,
  speedMetersPerSecond: t < 600 ? 3 : 4,
  stepsPerMinute: 170,
  powerInWatts: 0,
  totalDistanceInMeters: t <= 600 ? t * 3 : 1800 + (t - 600) * 4,
  timerDurationInSeconds: t,
}));
const entry = (patch: object = {}) => ({
  userId: "g",
  summaryId: "1-detail",
  activityId: 1,
  summary: { activityType: "RUNNING", startTimeInSeconds: START },
  samples,
  laps: [{ startTimeInSeconds: START }, { startTimeInSeconds: START + 600 }],
  ...patch,
});
const one = (patch?: object) => collectGarminRunDetails({ activityDetails: [entry(patch)] });

test("laps and curves come from the samples, and location never leaves", () => {
  const { found, details } = one();
  assert.equal(found, 1);
  const { startedAt, details: d } = details[0];
  assert.equal(startedAt, new Date(START * 1000).toISOString());
  assert.deepEqual(d.laps, [
    { seconds: 600, meters: 1800, avgHeartRate: 140, avgCadence: 170 },
    { seconds: 300, meters: 1200, avgHeartRate: 170, avgCadence: 170 },
  ]);
  assert.deepEqual(
    d.splits?.map((x) => [x.seconds, x.meters, x.avgHeartRate]),
    [
      [333, 1000, 140],
      [317, 1000, 145],
      [250, 1000, 170],
    ],
  );
  assert.equal(d.movingSeconds, null, "o relógio não informou: não inventa");
  assert.equal(d.step, 5);
  assert.equal(d.curves.speed?.length, 181);
  assert.equal(d.curves.speed?.[0], 3);
  assert.equal(d.curves.power, undefined, "sensor ausente não vira curva");
  assert.equal(d.curves.elevation, undefined);
  assert.ok(!/22\.9|43\.2|itude/.test(JSON.stringify(details)));
});

test("sparse recording is filled for a moment; a long gap stays empty", () => {
  const at = (t: number) => ({ startTimeInSeconds: START + t, heartRate: 130 });
  const hr = one({ samples: [at(0), at(20), at(100)], laps: null }).details[0].details.curves
    .heartRate!;
  assert.deepEqual(hr.slice(0, 5), [130, 130, 130, 130, 130]);
  assert.equal(hr[10], 130); // 30 s depois da última amostra
  assert.equal(hr[12], null);
  assert.equal(hr[20], 130);
});

test("other sports, pings and odd bodies are not kept", () => {
  assert.deepEqual(one({ summary: { activityType: "CYCLING", startTimeInSeconds: START } }), {
    found: 1,
    details: [],
  });
  assert.deepEqual(one({ samples: [] }), { found: 1, details: [] });
  assert.deepEqual(one({ samples: [null, 3, { startTimeInSeconds: "x" }] }).details, []);
  for (const body of [null, [], { activityDetails: [{ userId: "g", callbackURL: "x" }] }])
    assert.equal(collectGarminRunDetails(body).found, 0);
});

test("a long run stays small", () => {
  const long = Array.from({ length: 6 * 3600 }, (_, t) => ({
    ...samples[0],
    startTimeInSeconds: START + t,
    elevationInMeters: 100.123 + (t % 50),
    powerInWatts: 250,
  }));
  const laps = Array.from({ length: 60 }, (_, i) => ({ startTimeInSeconds: START + i * 360 }));
  const d = one({ samples: long, laps }).details[0].details;
  assert.ok(d.curves.heartRate!.length <= 720);
  assert.ok(JSON.stringify(d).length < 60_000);
});

test("time in zones: from the slowest to the fastest, without stops", () => {
  const details: RunDetails = {
    step: 10,
    curves: { speed: [0, null, 2, 1000 / 360, 1000 / 330, 5] },
    laps: [],
  };
  const zones = [
    { id: "Z2", paceSlowSec: 330, paceFastSec: 300 },
    { id: "Z1", paceSlowSec: 400, paceFastSec: 330 },
    { id: "Z3", paceSlowSec: 300, paceFastSec: null },
  ];
  assert.deepEqual(
    timeInZones(details, zones).map((z) => [z.id, z.seconds, z.percent]),
    [
      ["Z1", 20, 50],
      ["Z2", 10, 25],
      ["Z3", 10, 25],
    ],
  );
  assert.deepEqual(timeInZones({ ...details, curves: {} }, zones), []);
});
