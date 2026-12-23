// Run with: node --test tests/unit
// Conversão e envio de treinos com a Training API simulada. Sem rede ou banco.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { registerHooks } from "node:module";
import { GARMIN_SCHEDULE_URL, GARMIN_WORKOUT_URL } from "../../src/lib/garmin-api.server.ts";
import { loadGarminConfig, sealGarminTokens } from "../../src/lib/garmin-oauth.server.ts";
import { GarminNotAllowedError } from "../../src/lib/garmin-session.server.ts";
import {
  garminWorkoutInput,
  nextDateFor,
  planDateFor,
  toGarminWorkout,
} from "../../src/lib/garmin-workout.ts";
import {
  sendGarminWorkout,
  sendGarminWorkoutOnce,
  type GarminSendStatus,
} from "../../src/lib/garmin-workout-send.server.ts";
import { createGarminMemoryStore } from "../support/garmin-memory-store.ts";

const input = garminWorkoutInput.parse({
  code: "T1",
  type: "Intervalado Curto",
  sections: [
    { name: "warmup", items: [{ kind: "single", value: 7.5, unit: "min", zone: "Z1" }] },
    {
      name: "main",
      items: [
        {
          kind: "intervals",
          reps: 2,
          on: { kind: "single", value: 400, unit: "m", zone: "Z5" },
          off: { kind: "single", value: 90, unit: "sec", zone: "Z1" },
        },
        { kind: "test", meters: 3000, label: "Teste 3km" },
      ],
    },
  ],
  paces: [{ zone: "Z5", slowSec: 270, fastSec: 245.4 }],
});

test("converts units, unrolls repeats in order and describes the pace", () => {
  const { steps, ...rest } = toGarminWorkout(input);
  assert.deepEqual(rest, { workoutName: "T1 Intervalado Curto", sport: "RUNNING" });
  assert.deepEqual(
    steps.map((s) => [s.stepOrder, s.intensity, s.durationType, s.durationValue, s.description]),
    [
      [1, "WARMUP", "TIME", 450, "Z1"],
      [2, "INTERVAL", "DISTANCE", 400, "1/2 Z5 (4:05 a 4:30/km)"],
      [3, "RECOVERY", "TIME", 90, "Z1"],
      [4, "INTERVAL", "DISTANCE", 400, "2/2 Z5 (4:05 a 4:30/km)"],
      [5, "RECOVERY", "TIME", 90, "Z1"],
      [6, "ACTIVE", "DISTANCE", 3000, "Teste 3km"],
    ],
  );
});

// Os catálogos se importam sem extensão, o que o Node sozinho não resolve.
registerHooks({
  resolve: (specifier, context, next) =>
    next(/^\.\/planilha-[\w-]+$/.test(specifier) ? `${specifier}.ts` : specifier, context),
});

/** Todo objeto com code + sections dentro do catálogo, em qualquer nível. */
function findWorkouts(value: unknown): { code: string }[] {
  if (!value || typeof value !== "object") return [];
  if ("code" in value && "sections" in value) return [value as { code: string }];
  return Object.values(value).flatMap(findWorkouts);
}

for (const distance of ["5km", "10km", "21km", "42km"])
  test(`every ${distance} catalog workout is accepted`, async () => {
    const catalog = await import(`../../src/lib/planilha-${distance}-data.ts`);
    const workouts = findWorkouts({ ...catalog });
    assert.ok(workouts.length > 0);
    for (const workout of workouts)
      assert.ok(toGarminWorkout(garminWorkoutInput.parse({ ...workout, paces: [] })).steps.length);
  });

test("a workout without steps is refused", () => {
  assert.throws(() => toGarminWorkout({ ...input, sections: [{ name: "main", items: [] }] }));
});

test("next date includes today and crosses the year", () => {
  assert.equal(nextDateFor("QUA", "2026-12-23"), "2026-12-23");
  assert.equal(nextDateFor("TER", "2026-12-30"), "2027-01-05");
});

test("plan dates: week 1 starts on the Monday of the start week, cycle repeats", () => {
  const at = (weekNum: number, dayCode: string, start: string, today: string) =>
    planDateFor({ weekNum, dayCode }, start, today);
  assert.equal(at(1, "TER", "2026-12-23", "2026-12-23"), "2026-12-22");
  assert.equal(at(1, "DOM", "2026-12-23", "2026-12-23"), "2026-12-27");
  assert.equal(at(4, "SAB", "2026-12-23", "2026-12-23"), "2027-01-16");
  // Início numa segunda e num domingo.
  assert.equal(at(1, "SEG", "2026-12-28", "2026-12-23"), "2026-12-28");
  assert.equal(at(1, "SEG", "2026-12-27", "2026-12-23"), "2026-12-21");
  // Último dia do ciclo e primeiro do seguinte.
  assert.equal(at(1, "SEG", "2026-12-23", "2027-01-17"), "2026-12-21");
  assert.equal(at(1, "SEG", "2026-12-23", "2027-01-18"), "2027-01-18");
  // Instante: 01h UTC de segunda ainda é domingo no Brasil.
  assert.equal(at(1, "SEG", "2026-12-28T01:00:00+00:00", "2026-12-28"), "2026-12-21");
});

async function setup() {
  const config = await loadGarminConfig({
    GARMIN_CLIENT_ID: "cliente-ficticio",
    GARMIN_CLIENT_SECRET: "segredo-ficticio",
    GARMIN_TOKEN_KEYS: `1:${randomBytes(32).toString("base64")}`,
  });
  const memory = createGarminMemoryStore();
  const later = new Date(Date.now() + 86_400_000).toISOString();
  const sealed = await sealGarminTokens(config, "a", {
    access: "acesso",
    refresh: "renovacao",
    accessExpiresAt: later,
    refreshExpiresAt: later,
  });
  await memory.store.saveConnection({
    userId: "a",
    garminUserId: "garmin-a",
    permissions: ["WORKOUT_IMPORT"],
    ...sealed,
  } as Parameters<typeof memory.store.saveConnection>[0]);
  memory.consents.set("a", new Set(["workouts"]));
  const calls: { route: string; body: unknown }[] = [];
  const control = { scheduleStatus: 200 };
  const deps = {
    config,
    store: memory.store,
    fetch: async (url: string, init: RequestInit) => {
      assert.equal(new Headers(init.headers).get("authorization"), "Bearer acesso");
      calls.push({
        route: `${init.method} ${url}`,
        body: init.body ? JSON.parse(String(init.body)) : null,
      });
      if (url === GARMIN_WORKOUT_URL) return Response.json({ workoutId: 77 });
      if (init.method === "DELETE") return new Response(null, { status: 204 });
      return Response.json(5, { status: control.scheduleStatus });
    },
  };
  return { ...memory, deps, calls, control };
}

test("send: creates the workout and schedules it on the date", async () => {
  const t = await setup();
  const workout = toGarminWorkout(input);
  await sendGarminWorkout(t.deps, "a", workout, "2026-12-24");
  assert.deepEqual(t.calls, [
    { route: `POST ${GARMIN_WORKOUT_URL}`, body: workout },
    { route: `POST ${GARMIN_SCHEDULE_URL}`, body: { workoutId: 77, date: "2026-12-24" } },
  ]);
});

test("send: removes the workout when it cannot be scheduled", async () => {
  const t = await setup();
  t.control.scheduleStatus = 500;
  await assert.rejects(sendGarminWorkout(t.deps, "a", toGarminWorkout(input), "2026-12-24"), {
    status: 500,
  });
  assert.equal(t.calls.at(-1)?.route, `DELETE ${GARMIN_WORKOUT_URL}/77`);
});

test("send: nothing reaches Garmin without the workouts consent", async () => {
  const t = await setup();
  t.consents.set("a", new Set(["activities"]));
  await assert.rejects(
    sendGarminWorkout(t.deps, "a", toGarminWorkout(input), "2026-12-24"),
    GarminNotAllowedError,
  );
  assert.equal(t.calls.length, 0);
});

/** Mesma regra de garmin_claim_send, conferida no banco em garmin_coach_sending.sql. */
function memorySends() {
  const rows = new Map<string, { hash: string; status: GarminSendStatus; id: number | null }>();
  return {
    rows,
    async claim(s: { date: string; key: string; hash: string; force: boolean }) {
      const id = `${s.date}|${s.key}`;
      const row = rows.get(id);
      const free =
        !row ||
        row.status === "failed" ||
        (row.status === "sent" && (row.hash !== s.hash || s.force)) ||
        (row.status === "unconfirmed" && s.force);
      if (!free) return { claimed: false, status: row.status, previousId: row.id };
      rows.set(id, { hash: s.hash, status: "sending", id: row?.id ?? null });
      return { claimed: true, status: "sending" as const, previousId: row?.id ?? null };
    },
    async finish(
      s: { date: string; key: string },
      r: { status: "sent"; workoutId: number } | { status: "unconfirmed" | "failed" },
    ) {
      const row = rows.get(`${s.date}|${s.key}`)!;
      row.status = r.status;
      if (r.status === "sent") row.id = r.workoutId;
    },
  };
}

test("send once: coach and athlete do not duplicate, a changed workout replaces the old", async () => {
  const t = await setup();
  const deps = { ...t.deps, sends: memorySends() };
  const send = { userId: "a", date: "2026-12-24", key: "10km:T1", sentBy: "coach", force: false };
  const workout = toGarminWorkout(input);
  assert.equal(await sendGarminWorkoutOnce(deps, send, workout), "sent");
  t.calls.length = 0;
  assert.equal(await sendGarminWorkoutOnce(deps, { ...send, sentBy: "a" }, workout), "already");
  assert.equal(t.calls.length, 0);
  const changed = { ...workout, steps: workout.steps.slice(1) };
  assert.equal(await sendGarminWorkoutOnce(deps, send, changed), "sent");
  assert.deepEqual(
    t.calls.map((c) => c.route),
    [
      `POST ${GARMIN_WORKOUT_URL}`,
      `POST ${GARMIN_SCHEDULE_URL}`,
      `DELETE ${GARMIN_WORKOUT_URL}/77`,
    ],
  );
});

test("send once: a refusal can be retried, a missing answer only on request", async () => {
  const t = await setup();
  const deps = { ...t.deps, sends: memorySends() };
  const send = { userId: "a", date: "2026-12-24", key: "10km:T1", sentBy: "a", force: false };
  const workout = toGarminWorkout(input);
  t.control.scheduleStatus = 500;
  await assert.rejects(sendGarminWorkoutOnce(deps, send, workout));
  t.control.scheduleStatus = 200;
  const answer = deps.fetch;
  deps.fetch = async () => {
    throw new Error("sem rede");
  };
  await assert.rejects(sendGarminWorkoutOnce(deps, send, workout), { status: null });
  deps.fetch = answer;
  assert.equal(await sendGarminWorkoutOnce(deps, send, workout), "unconfirmed");
  assert.equal(await sendGarminWorkoutOnce(deps, { ...send, force: true }, workout), "sent");
});
