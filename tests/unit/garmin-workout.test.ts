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
  MAX_DESCRIPTION,
  garminDescription,
  garminInputFrom,
  garminWorkoutInput,
  nextDateFor,
  planDateFor,
  toGarminWorkout,
} from "../../src/lib/garmin-workout.ts";
import {
  moveSentGarminWorkout,
  readGarminDays,
  sendGarminWorkout,
  sendGarminWorkoutOnce,
  type GarminSendAttempt,
  type GarminSendStatus,
} from "../../src/lib/garmin-workout-send.server.ts";
import { garminWorkoutToFit } from "../../src/lib/planilha-fit-export.ts";
import { createGarminMemoryStore } from "../support/garmin-memory-store.ts";

const step = (
  stepOrder: number,
  intensity: string,
  durationType: string,
  durationValue: number,
  description: string,
) => ({
  type: "WorkoutStep",
  stepOrder,
  intensity,
  description,
  durationType,
  durationValue,
  targetType: "OPEN",
});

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

test("converts units, keeps the repeat block and sends the pace as a target", () => {
  const z5 = { targetType: "PACE", targetValueLow: 3.704, targetValueHigh: 4.075 };
  assert.deepEqual(toGarminWorkout(input), {
    workoutName: "T1 Intervalado Curto",
    description: [
      "- Aquecimento: 7 min 30 s Z1",
      "- 2x: 400 m Z5 (4:05 a 4:30/km) + 1 min 30 s Z1",
      "- Corrida: 3 km Teste 3km",
    ].join("\n"),
    sport: "RUNNING",
    steps: [
      step(1, "WARMUP", "TIME", 450, "Z1"),
      {
        type: "WorkoutRepeatStep",
        stepOrder: 2,
        repeatType: "REPEAT_UNTIL_STEPS_CMPLT",
        repeatValue: 2,
        skipLastRestStep: false,
        steps: [
          { ...step(3, "INTERVAL", "DISTANCE", 400, "Z5 (4:05 a 4:30/km)"), ...z5 },
          step(4, "RECOVERY", "TIME", 90, "Z1"),
        ],
      },
      step(5, "ACTIVE", "DISTANCE", 3000, "Teste 3km"),
    ],
  });
});

// Treino fictício do pedido: 10 min, 5x (800 m a 4:50-5:10 + 2 min de trote), 10 min.
const example = garminInputFrom(
  {
    code: "T2",
    type: "Intervalado Longo",
    note: "Percurso plano",
    sections: [
      { name: "warmup", items: [{ kind: "single", value: 10, unit: "min", zone: "Z1" }] },
      {
        name: "main",
        items: [
          {
            kind: "intervals",
            reps: 5,
            on: { kind: "single", value: 800, unit: "m", zone: "Z4" },
            off: { kind: "single", value: 2, unit: "min", zone: "Z1" },
          },
        ],
      },
      { name: "recovery", items: [{ kind: "single", value: 10, unit: "min", zone: "Z1" }] },
    ],
  },
  [{ id: "Z4", paceSlowSec: 310, paceFastSec: 290 }],
);

test("example workout: order, repeats, pace range and note", () => {
  const { steps, description } = toGarminWorkout(garminWorkoutInput.parse(example));
  assert.equal(
    description,
    [
      "- Aquecimento: 10 min Z1",
      "- 5x: 800 m Z4 (4:50 a 5:10/km) + 2 min Z1",
      "- Desaquecimento: 10 min Z1",
      "Observação: Percurso plano",
    ].join("\n"),
  );
  const [warmup, block, cooldown] = steps;
  assert.deepEqual(warmup, step(1, "WARMUP", "TIME", 600, "Z1"));
  assert.deepEqual(cooldown, step(5, "COOLDOWN", "TIME", 600, "Z1"));
  assert.ok(block.type === "WorkoutRepeatStep" && block.repeatValue === 5);
  const [run, jog] = block.steps;
  // O ritmo mais lento (5:10) é a velocidade menor.
  assert.ok(run.targetType === "PACE" && run.targetValueLow < run.targetValueHigh);
  assert.equal(Math.round(1000 / run.targetValueLow), 310);
  assert.equal(Math.round(1000 / run.targetValueHigh), 290);
  assert.deepEqual(jog, step(4, "RECOVERY", "TIME", 120, "Z1"));
});

test("summary fits the limit without cutting the note", () => {
  const { steps } = toGarminWorkout(garminWorkoutInput.parse(example));
  const block = steps[1];
  const note = "n".repeat(500);
  // Sobra pouco espaço: saem os ritmos, ficam todas as linhas.
  const compact = garminDescription(Array(12).fill(block), note);
  assert.ok(compact.length <= MAX_DESCRIPTION && compact.endsWith(`Observação: ${note}`));
  assert.ok(!compact.includes("/km"));
  assert.equal(compact.match(/- 5x: 800 m Z4 \+ 2 min Z1/g)?.length, 12);
  // Nem assim cabe: avisa que continua.
  for (const n of ["", note, "n".repeat(900)]) {
    const cut = garminDescription(Array(100).fill(block), n);
    assert.ok(cut.length <= MAX_DESCRIPTION);
    assert.ok(cut.includes("- (continua no relógio)") && cut.endsWith(n));
  }
});

test("a zone without a limit stays open, with the pace in the text", () => {
  const paces = [{ zone: "Z5", slowSec: 240, fastSec: null }];
  const block = toGarminWorkout({ ...input, paces }).steps[1];
  assert.ok(block.type === "WorkoutRepeatStep");
  assert.equal(block.steps[0].targetType, "OPEN");
  assert.equal(block.steps[0].description, "Z5 (mais rápido que 4:00/km)");
});

test("steps over the limit are refused, counting blocks and their steps", () => {
  const one = { kind: "single" as const, value: 1, unit: "min" as const, zone: "Z1" };
  const of = (n: number) =>
    [50, 50, 50].map((size, i) => ({
      name: "main" as const,
      items: Array.from({ length: Math.max(0, Math.min(size, n - i * 50)) }, () => one),
    }));
  assert.equal(toGarminWorkout({ ...input, sections: of(100) }).steps.length, 100);
  assert.throws(() => toGarminWorkout({ ...input, sections: of(101) }));
});

/** Lê um .FIT pela numeração oficial (perfil 21.223), sem usar o gerador. */
function readFit(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const crc = (end: number) => {
    let value = 0;
    for (const byte of bytes.subarray(0, end)) {
      value ^= byte;
      for (let bit = 0; bit < 8; bit++) value = value & 1 ? (value >> 1) ^ 0xa001 : value >> 1;
    }
    return value;
  };
  assert.equal(view.getUint32(4, true), bytes.length - 16);
  assert.equal(view.getUint16(12, true), crc(12));
  assert.equal(view.getUint16(bytes.length - 2, true), crc(bytes.length - 2));
  const definitions = new Map<number, { message: number; fields: number[][] }>();
  const records: { message: number; fields: Record<number, number | string> }[] = [];
  let at = 14;
  while (at < bytes.length - 2) {
    const header = bytes[at++];
    if (header & 0x40) {
      const count = bytes[at + 4];
      const fields = Array.from({ length: count }, (_, i) => [
        ...bytes.subarray(at + 5 + i * 3, at + 8 + i * 3),
      ]);
      definitions.set(header & 15, { message: view.getUint16(at + 2, true), fields });
      at += 5 + count * 3;
      continue;
    }
    const { message, fields } = definitions.get(header & 15)!;
    const values: Record<number, number | string> = {};
    for (const [num, size, type] of fields) {
      values[num] =
        type === 7
          ? new TextDecoder("utf-8", { fatal: true })
              .decode(bytes.subarray(at, at + size))
              .replace(/\0+$/, "")
          : size === 4
            ? view.getUint32(at, true)
            : size === 2
              ? view.getUint16(at, true)
              : bytes[at];
      at += size;
    }
    records.push({ message, fields: values });
  }
  return records;
}

test(".FIT file: official field numbers, repeat block and speed target", () => {
  const records = readFit(garminWorkoutToFit(toGarminWorkout(example)));
  const [workout] = records.filter((r) => r.message === 26);
  // esporte (1 = corrida), quantidade de etapas, nome
  assert.deepEqual(workout.fields, { 4: 1, 6: 5, 8: "T2 Intervalado Longo" });
  // duração (tipo, valor), alvo (tipo, valor, mínimo, máximo), intensidade, texto
  assert.deepEqual(
    records
      .filter((r) => r.message === 27)
      .map(({ fields: f }) => [f[254], f[1], f[2], f[3], f[4], f[5], f[6], f[7], f[8]]),
    [
      [0, 0, 600_000, 2, 0, 0, 0, 2, "Z1"],
      [1, 1, 80_000, 0, 0, 3226, 3448, 5, "Z4 (4:50 a 5:10/km)"],
      [2, 0, 120_000, 2, 0, 0, 0, 4, "Z1"],
      [3, 6, 1, 2, 5, 0, 0, 0, ""],
      [4, 0, 600_000, 2, 0, 0, 0, 3, "Z1"],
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

const zones = [
  { id: "Z1", paceSlowSec: 500, paceFastSec: 395 },
  { id: "Z5", paceSlowSec: 261, paceFastSec: null },
];

for (const distance of ["5km", "10km", "21km", "42km"])
  test(`every ${distance} catalog workout is accepted`, async () => {
    const catalog = await import(`../../src/lib/planilha-${distance}-data.ts`);
    const workouts = findWorkouts({ ...catalog });
    assert.ok(workouts.length > 0);
    for (const workout of workouts) {
      const parsed = garminWorkoutInput.parse(garminInputFrom(workout, zones));
      const sent = toGarminWorkout(parsed);
      const all = sent.steps.flatMap((s) =>
        s.type === "WorkoutRepeatStep" ? [s, ...s.steps] : [s],
      );
      assert.deepEqual(
        all.map((s) => s.stepOrder),
        all.map((_, i) => i + 1),
      );
      // Tempo e distância enviados = prescritos.
      const expected = { TIME: 0, DISTANCE: 0 };
      const add = (value: number, unit: string, reps = 1) => {
        if (unit === "m") expected.DISTANCE += value * reps;
        else expected.TIME += value * reps * (unit === "min" ? 60 : 1);
      };
      for (const it of parsed.sections.flatMap((s) => s.items)) {
        if (it.kind === "single") add(it.value, it.unit);
        else if (it.kind === "test") add(it.meters, "m");
        else for (const part of [it.on, it.off]) add(part.value, part.unit, it.reps);
      }
      const total = { TIME: 0, DISTANCE: 0 };
      for (const s of sent.steps)
        for (const part of s.type === "WorkoutRepeatStep" ? s.steps : [s])
          total[part.durationType] +=
            part.durationValue * (s.type === "WorkoutRepeatStep" ? s.repeatValue : 1);
      assert.deepEqual(total, expected);
      assert.equal(
        readFit(garminWorkoutToFit(sent)).filter((r) => r.message === 27).length,
        all.length,
      );
    }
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
  const control: { scheduleStatus: number; steps?: unknown } = { scheduleStatus: 200 };
  const deps = {
    config,
    store: memory.store,
    fetch: async (url: string, init: RequestInit) => {
      assert.equal(new Headers(init.headers).get("authorization"), "Bearer acesso");
      calls.push({
        route: `${init.method} ${url}`,
        body: init.body ? JSON.parse(String(init.body)) : null,
      });
      if (url === GARMIN_WORKOUT_URL) return Response.json({ workoutId: 77, steps: control.steps });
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

test("send: a workout stored with another structure is removed, not scheduled", async () => {
  const t = await setup();
  const workout = toGarminWorkout(input);
  t.control.steps = workout.steps;
  await sendGarminWorkout(t.deps, "a", workout, "2026-12-24");
  // O bloco voltou sem as etapas dele.
  t.control.steps = workout.steps.map((s) => ({ ...s, steps: undefined }));
  t.calls.length = 0;
  await assert.rejects(sendGarminWorkout(t.deps, "a", workout, "2026-12-24"), { status: 200 });
  assert.deepEqual(
    t.calls.map((c) => c.route),
    [`POST ${GARMIN_WORKOUT_URL}`, `DELETE ${GARMIN_WORKOUT_URL}/77`],
  );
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
  const attempts: GarminSendAttempt[] = [];
  return {
    rows,
    attempts,
    async record(attempt: GarminSendAttempt) {
      attempts.push(attempt);
    },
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
    async find(s: { date: string; key: string }) {
      const row = rows.get(`${s.date}|${s.key}`);
      return row ? { status: row.status, workoutId: row.id } : null;
    },
    async move(s: { date: string; key: string }, date: string) {
      if (rows.has(`${date}|${s.key}`)) throw new Error("duplicado");
      rows.set(`${date}|${s.key}`, rows.get(`${s.date}|${s.key}`)!);
      rows.delete(`${s.date}|${s.key}`);
    },
    async remove(s: { date: string; key: string }) {
      rows.delete(`${s.date}|${s.key}`);
    },
    async listSent(_userId: string, since: string) {
      return [...rows].flatMap(([id, row]) => {
        const [date, key] = id.split("|");
        return row.status === "sent" && row.id !== null && date >= since
          ? [{ date, key, workoutId: row.id }]
          : [];
      });
    },
    async listAthletes() {
      return ["a"];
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

test("move day: the scheduled workout changes date without a copy left behind", async () => {
  const t = await setup();
  const deps = { ...t.deps, sends: memorySends() };
  const send = { userId: "a", date: "2026-12-25", key: "10km:T1", sentBy: "a", force: false };
  assert.equal(await moveSentGarminWorkout(deps, send, "2026-12-24"), "none");
  assert.equal(t.calls.length, 0);
  await sendGarminWorkoutOnce(deps, send, toGarminWorkout(input));
  t.calls.length = 0;
  const answer = deps.fetch;
  const list = `${GARMIN_SCHEDULE_URL}?startDate=2026-12-25&endDate=2026-12-25`;
  deps.fetch = async (url, init) => {
    const other = await answer(url, init);
    if (url === list)
      return Response.json([
        { scheduleId: 8, workoutId: 1, date: "2026-12-25" },
        { scheduleId: 9, workoutId: 77, date: "2026-12-25" },
      ]);
    return init.method === "PUT" ? new Response(null, { status: 204 }) : other;
  };
  assert.equal(await moveSentGarminWorkout(deps, send, "2026-12-24"), "moved");
  assert.deepEqual(t.calls, [
    { route: `GET ${list}`, body: null },
    {
      route: `PUT ${GARMIN_SCHEDULE_URL}/9`,
      body: { scheduleId: 9, workoutId: 77, date: "2026-12-24" },
    },
  ]);
  assert.deepEqual([...deps.sends.rows.keys()], ["2026-12-24|10km:T1"]);
});

test("move day: when Garmin refuses, the old workout leaves the calendar", async () => {
  const t = await setup();
  const deps = { ...t.deps, sends: memorySends() };
  const send = { userId: "a", date: "2026-12-25", key: "10km:T1", sentBy: "a", force: false };
  await sendGarminWorkoutOnce(deps, send, toGarminWorkout(input));
  const answer = deps.fetch;
  deps.fetch = async () => {
    throw new Error("sem rede");
  };
  assert.equal(await moveSentGarminWorkout(deps, send, "2026-12-24"), "kept");
  assert.equal(deps.sends.rows.size, 1);
  deps.fetch = answer;
  t.control.scheduleStatus = 500;
  t.calls.length = 0;
  assert.equal(await moveSentGarminWorkout(deps, send, "2026-12-24"), "resend");
  assert.equal(t.calls.at(-1)?.route, `DELETE ${GARMIN_WORKOUT_URL}/77`);
  assert.equal(deps.sends.rows.size, 0);
});

test("read days: only our workouts whose date changed on Garmin", async () => {
  const t = await setup();
  const deps = { ...t.deps, sends: memorySends() };
  assert.deepEqual(await readGarminDays(deps, "a", "2026-12-23"), []);
  assert.equal(t.calls.length, 0); // nada enviado: nem consulta a Garmin
  const row = (id: number) => ({ hash: "h", status: "sent" as const, id });
  deps.sends.rows.set("2026-12-25|10km:T2", row(77));
  deps.sends.rows.set("2026-12-27|10km:T3", row(78));
  deps.sends.rows.set("2026-12-29|10km:T4", row(79));
  deps.sends.rows.set("2026-12-20|10km:T1", row(76));
  const routes: string[] = [];
  deps.fetch = async (url, init) => {
    routes.push(`${init.method} ${url}`);
    return Response.json([
      { scheduleId: 1, workoutId: 77, date: "2026-12-24" },
      { scheduleId: 2, workoutId: 78, date: "2026-12-27" },
      { scheduleId: 3, workoutId: 500, date: "2026-12-26" }, // de outro app
    ]); // o 79 foi apagado pelo atleta
  };
  assert.deepEqual(await readGarminDays(deps, "a", "2026-12-23"), [
    { date: "2026-12-25", key: "10km:T2", newDate: "2026-12-24" },
  ]);
  assert.deepEqual(routes, [`GET ${GARMIN_SCHEDULE_URL}?startDate=2026-12-23&endDate=2026-12-29`]);
  t.consents.set("a", new Set(["activities"]));
  await assert.rejects(readGarminDays(deps, "a", "2026-12-23"), GarminNotAllowedError);
  assert.equal(routes.length, 1);
});

test("attempts: each send leaves its step and code, never the content", async () => {
  const t = await setup();
  const deps = { ...t.deps, sends: memorySends() };
  const send = { userId: "a", date: "2026-12-24", key: "10km:T1", sentBy: "coach", force: false };
  const workout = toGarminWorkout(input);
  const last = () => ({ ...deps.sends.attempts.at(-1)!, durationMs: 0 });
  const base = { userId: "a", date: "2026-12-24", key: "10km:T1", durationMs: 0 };

  t.control.scheduleStatus = 429;
  await assert.rejects(sendGarminWorkoutOnce(deps, send, workout));
  const refused = { operation: "send", result: "failed", step: "schedule", httpStatus: 429 };
  assert.deepEqual(last(), { ...base, ...refused });

  t.control.scheduleStatus = 200;
  await sendGarminWorkoutOnce(deps, send, workout);
  const accepted = { operation: "send", result: "accepted", step: null, httpStatus: null };
  assert.deepEqual(last(), { ...base, ...accepted });
  // Já enviado: nada foi à Garmin, não é tentativa.
  await sendGarminWorkoutOnce(deps, send, workout);
  assert.equal(deps.sends.attempts.length, 2);

  const answer = deps.fetch;
  // A cópia antiga não saiu: o envio vale, e a sobra fica registrada.
  deps.fetch = async (url, init) =>
    init.method === "DELETE" ? new Response(null, { status: 500 }) : answer(url, init);
  assert.equal(await sendGarminWorkoutOnce(deps, { ...send, force: true }, workout), "sent");
  const leftover = { operation: "cleanup", result: "failed", step: "workout", httpStatus: 500 };
  assert.deepEqual(last(), { ...base, ...leftover });

  deps.fetch = async () => {
    throw new Error("sem rede");
  };
  await assert.rejects(sendGarminWorkoutOnce(deps, { ...send, force: true }, workout));
  const lost = { operation: "send", result: "unconfirmed", step: "workout", httpStatus: null };
  assert.deepEqual(last(), { ...base, ...lost });

  t.consents.set("a", new Set());
  await assert.rejects(sendGarminWorkoutOnce(deps, { ...send, force: true }, workout));
  const denied = { operation: "send", result: "failed", step: "authorization", httpStatus: null };
  assert.deepEqual(last(), { ...base, ...denied });
});

test("attempts: failing to record never changes the send", async () => {
  const t = await setup();
  const sends = {
    ...memorySends(),
    record: async () => {
      throw new Error("tabela ainda não existe");
    },
  };
  const send = { userId: "a", date: "2026-12-24", key: "10km:T1", sentBy: "a", force: false };
  assert.equal(
    await sendGarminWorkoutOnce({ ...t.deps, sends }, send, toGarminWorkout(input)),
    "sent",
  );
});

test("attempts: a move records the refusal and, if it stays there, the leftover", async () => {
  const t = await setup();
  const deps = { ...t.deps, sends: memorySends() };
  const send = { userId: "a", date: "2026-12-25", key: "10km:T1", sentBy: "a", force: false };
  await sendGarminWorkoutOnce(deps, send, toGarminWorkout(input));
  deps.fetch = async () => new Response(null, { status: 500 });
  assert.equal(await moveSentGarminWorkout(deps, send, "2026-12-24"), "kept");
  assert.deepEqual(
    deps.sends.attempts.slice(1).map((a) => [a.operation, a.result, a.step, a.httpStatus]),
    [
      ["move", "failed", "schedule", 500],
      ["cleanup", "failed", "workout", 500],
    ],
  );
});
