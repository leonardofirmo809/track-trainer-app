// Run with: node --test tests/unit
// O que cada treino vira na Garmin não pode mudar sem querer: um conteúdo diferente
// marca como "alterado" tudo o que já foi enviado. A referência está em
// tests/fixtures/garmin-conversion.json. Se a mudança foi pedida e aprovada:
//   UPDATE_GARMIN_GOLDEN=1 node --test tests/unit/garmin-conversion-golden.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import {
  garminInputFrom,
  garminWorkoutHash,
  garminWorkoutInput,
  toGarminWorkout,
  type GarminWorkout,
  type GarminWorkoutInput,
} from "../../src/lib/garmin-workout.ts";
import { garminWorkoutToFit } from "../../src/lib/planilha-fit-export.ts";
import { calcularTeste3km } from "../../src/lib/teste-3km.ts";

// Os catálogos se importam sem extensão, o que o Node sozinho não resolve.
registerHooks({
  resolve: (specifier, context, next) =>
    next(/^\.\/[\w-]+$/.test(specifier) ? `${specifier}.ts` : specifier, context),
});
const { calendarWorkoutSchema } = await import("../../src/lib/training-calendar.ts");

const FILE = new URL("../fixtures/garmin-conversion.json", import.meta.url);
const CATALOGS = {
  "5km": "WORKOUTS",
  "10km": "WORKOUTS_10KM",
  "21km": "WORKOUTS_21KM",
  "42km": "WORKOUTS_42KM",
} as const;
const { zones } = calcularTeste3km(15 * 60);

const convert = (workout: unknown, paces: typeof zones | null) =>
  toGarminWorkout(garminWorkoutInput.parse(garminInputFrom(workout, paces)));

type Found = [path: string, workout: { code: string }];
/** Cada treino com o caminho dele: "nível.fase.semana.posição código". */
function findWorkouts(value: unknown, path: string[] = []): Found[] {
  if (!value || typeof value !== "object") return [];
  if ("code" in value && "sections" in value)
    return [[`${path.join(".")} ${value.code}`, value as { code: string }]];
  return Object.entries(value).flatMap(([key, child]) => findWorkouts(child, [...path, key]));
}

const catalog = async (distance: keyof typeof CATALOGS) =>
  findWorkouts((await import(`../../src/lib/planilha-${distance}-data.ts`))[CATALOGS[distance]]);

test("catalog conversion is unchanged: Garmin content and .FIT file", async (t) => {
  // O arquivo .FIT leva a hora em que foi gerado.
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 1) });
  const actual: Record<string, Record<string, string>> = {};
  for (const distance of Object.keys(CATALOGS) as (keyof typeof CATALOGS)[]) {
    actual[distance] = {};
    for (const [path, workout] of await catalog(distance)) {
      const paced = convert(workout, zones);
      const fit = createHash("sha256").update(garminWorkoutToFit(paced)).digest("hex");
      actual[distance][path] = [
        garminWorkoutHash(paced),
        garminWorkoutHash(convert(workout, null)),
        fit.slice(0, 16),
      ].join(" ");
    }
  }
  if (process.env.UPDATE_GARMIN_GOLDEN)
    writeFileSync(FILE, `${JSON.stringify(actual, null, 2)}\n`);
  assert.deepEqual(actual, JSON.parse(readFileSync(FILE, "utf8")));
});

test("the calendar sends the same content as the plan", async () => {
  for (const distance of Object.keys(CATALOGS) as (keyof typeof CATALOGS)[])
    for (const [path, workout] of await catalog(distance))
      assert.deepEqual(
        convert(calendarWorkoutSchema.parse(workout), zones),
        convert(workout, zones),
        `${distance} ${path}`,
      );
});

test("a zone with both limits always reaches Garmin as a pace target", async () => {
  const closed = new Set<string>(zones.filter((z) => z.paceFastSec).map((z) => z.id));
  for (const distance of Object.keys(CATALOGS) as (keyof typeof CATALOGS)[])
    for (const [path, workout] of await catalog(distance))
      for (const step of convert(workout, zones).steps)
        for (const s of step.type === "WorkoutRepeatStep" ? step.steps : [step]) {
          const zone = s.description.split(" ")[0];
          const expected = closed.has(zone) ? "PACE" : "OPEN";
          assert.equal(s.targetType, expected, `${distance} ${path}: ${s.description}`);
        }
});

/** Uma linha por etapa, para a referência ser lida por gente. */
const lines = ({ steps }: GarminWorkout): string[] =>
  steps.flatMap((s) => {
    if (s.type === "WorkoutRepeatStep")
      return [`${s.repeatValue}x`, ...lines({ steps: s.steps } as GarminWorkout)];
    const target = s.targetType === "PACE" ? ` ${s.targetValueLow}-${s.targetValueHigh} m/s` : "";
    const unit = s.durationType === "TIME" ? "s" : "m";
    return [`${s.intensity} ${s.durationValue}${unit} ${s.targetType}${target}`];
  });

type Item = GarminWorkoutInput["sections"][number]["items"][number];
type Single = Extract<Item, { kind: "single" }>;
const one = (value: number, unit: Single["unit"], zone: string): Single => ({
  kind: "single",
  value,
  unit,
  zone,
});
const repeat = (reps: number, on: Single, off: Single): Item => ({
  kind: "intervals",
  reps,
  on,
  off,
});
type Section = GarminWorkoutInput["sections"][number]["name"];
const Z1 = "1.887-2.39 m/s";
const Z4 = "3.208-3.616 m/s";
const formats: [string, Section, Item, string[]][] = [
  ["aquecimento por tempo", "warmup", one(10, "min", "Z1"), [`WARMUP 600s PACE ${Z1}`]],
  ["desaquecimento por distância", "recovery", one(1000, "m", "Z1"), [`COOLDOWN 1000m PACE ${Z1}`]],
  ["contínuo em segundos", "main", one(45, "sec", "Z4"), [`ACTIVE 45s PACE ${Z4}`]],
  ["complemento", "complement", one(5, "min", "Z1"), [`ACTIVE 300s PACE ${Z1}`]],
  [
    "tiros com recuperação por tempo",
    "main",
    repeat(5, one(800, "m", "Z4"), one(2, "min", "Z1")),
    ["5x", `INTERVAL 800m PACE ${Z4}`, `RECOVERY 120s PACE ${Z1}`],
  ],
  [
    "tiros com recuperação por distância",
    "main",
    repeat(6, one(1, "min", "Z4"), one(200, "m", "Z1")),
    ["6x", `INTERVAL 60s PACE ${Z4}`, `RECOVERY 200m PACE ${Z1}`],
  ],
  [
    "um tiro só não vira repetição",
    "main",
    repeat(1, one(400, "m", "Z4"), one(90, "sec", "Z1")),
    [`INTERVAL 400m PACE ${Z4}`, `RECOVERY 90s PACE ${Z1}`],
  ],
  [
    "Z5 não tem limite rápido",
    "main",
    repeat(8, one(30, "sec", "Z5"), one(1, "min", "Z1")),
    ["8x", "INTERVAL 30s OPEN", `RECOVERY 60s PACE ${Z1}`],
  ],
  ["teste", "main", { kind: "test", meters: 3000, label: "Teste 3 km" }, ["ACTIVE 3000m OPEN"]],
];

for (const [name, section, item, expected] of formats)
  test(`format: ${name}`, () => {
    const workout = { code: "X", type: "Formato", sections: [{ name: section, items: [item] }] };
    assert.deepEqual(lines(convert(workout, zones)), expected);
    // Sem avaliação não há ritmo para vigiar; o resto do treino é o mesmo.
    assert.deepEqual(
      lines(convert(workout, null)),
      expected.map((line) => line.replace(/PACE .*/, "OPEN")),
    );
  });
