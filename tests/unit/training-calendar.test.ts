// Run with: node --test tests/unit
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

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
const {
  athleteMayMove,
  calendarWorkoutSchema,
  doneIds,
  intensityOf,
  phasesOf,
  plannedOf,
  planToCalendar,
  segmentsOf,
  shiftView,
  visibleWeeks,
  weekTotals,
} = await import("../../src/lib/training-calendar.ts");

const run30 = calendarWorkoutSchema.parse({
  code: "T1",
  type: "Base aeróbia",
  zones: ["Z2"],
  sections: [{ name: "main", items: [{ kind: "single", value: 30, unit: "min", zone: "Z2" }] }],
});
const entry = (id: string, date: string, position = 1, completed = false) => ({
  id,
  date,
  position,
  advancedFrom: null,
  completed,
  workout: run30,
  seen: "x",
});
const run = (id: string, date: string) => ({
  id,
  date,
  durationSeconds: 1500,
  distanceMeters: 5000,
});

test("weeks start on Monday and cover the whole month", () => {
  assert.deepEqual(visibleWeeks("2027-01-03", "semana"), ["2026-12-28"]); // domingo
  const january = visibleWeeks("2027-01-20", "mes");
  assert.deepEqual([january[0], january.at(-1), january.length], ["2026-12-28", "2027-01-25", 5]);
  assert.equal(visibleWeeks("2027-02-10", "mes").length, 4); // fevereiro de 2027 começa na segunda
  assert.equal(shiftView("2027-01-31", "mes", 1), "2027-02-01");
  assert.equal(shiftView("2027-01-31", "mes", -1), "2026-12-01");
  assert.equal(shiftView("2026-12-28", "semana", 1), "2027-01-04");
});

const base = {
  planType: "10km" as const,
  level: 1 as const,
  phase: 1,
  weekDays: ["TER", "SEX", "DOM"] as ("TER" | "SEX" | "DOM")[],
  start: "2026-12-28",
  overrides: {},
};

test("a plan lands on the chosen weekdays, in order, with rest days free", () => {
  const { days, before, withoutDay } = planToCalendar(base);
  assert.equal(days.length, 12);
  assert.deepEqual([before, withoutDay], [0, []]);
  assert.deepEqual(
    days.slice(0, 4).map((d) => d.date),
    ["2026-12-29", "2027-01-01", "2027-01-03", "2027-01-05"],
  );
  assert.equal(new Set(days.map((d) => d.source)).size, 12);
  // Mesmo plano e início: mesmas origens, então o banco recusa a repetição.
  assert.deepEqual(planToCalendar(base).days, days);
});

test("starting midweek leaves out only what would fall before", () => {
  const { days, before } = planToCalendar({ ...base, start: "2026-12-31" });
  assert.equal(before, 1);
  assert.equal(days[0].date, "2027-01-01");
  assert.equal(days.length, 11);
});

test("the coach's adjustments are copied and the original plan is untouched", () => {
  const code = planToCalendar(base).days[0].workout.code;
  const overrides = { "1": { "0": { [code]: { note: "Percurso plano" } } } };
  assert.equal(planToCalendar({ ...base, overrides }).days[0].workout.note, "Percurso plano");
  assert.notEqual(planToCalendar(base).days[0].workout.note, "Percurso plano");
});

test("every plan of every distance fits the calendar format", () => {
  for (const planType of ["5km", "10km", "21km", "42km"] as const)
    for (const level of [1, 2] as const)
      for (const { phase } of phasesOf(planType)) {
        const { days } = planToCalendar({ ...base, planType, level, phase });
        assert.ok(days.length >= 8, `${planType} ${level} ${phase}`);
        for (const d of days) assert.ok(segmentsOf(d.workout, 300).every((s) => s.seconds > 0));
      }
});

test("steps, totals and intensity", () => {
  const w = calendarWorkoutSchema.parse({
    ...run30,
    sections: [
      { name: "warmup", items: [{ kind: "single", value: 10, unit: "min", zone: "Z1" }] },
      {
        name: "main",
        items: [
          {
            kind: "intervals",
            reps: 3,
            on: { kind: "single", value: 400, unit: "m", zone: "Z4" },
            off: { kind: "single", value: 60, unit: "sec", zone: "Z1" },
          },
        ],
      },
    ],
  });
  assert.equal(segmentsOf(w, 300).length, 7);
  assert.equal(intensityOf(w, 300), "high");
  assert.equal(intensityOf(run30, 300), "low");
  assert.deepEqual(plannedOf(w, 0), { minutes: null, meters: null }); // sem avaliação não inventa
  assert.equal(plannedOf(run30, 0).minutes, 30);
  assert.ok(
    !calendarWorkoutSchema.safeParse({ ...run30, sections: [{ name: "main", items: [] }] }).success,
  );
});

test("one run completes one workout of its day; a manual mark counts too", () => {
  const two = [
    entry("a", "2027-01-05", 1),
    entry("b", "2027-01-05", 2),
    entry("c", "2027-01-06", 1, true),
  ];
  assert.deepEqual([...doneIds(two, [run("r", "2027-01-05")])], ["a", "c"]);
});

test("weekly totals and adherence", () => {
  const list = [
    entry("a", "2027-01-04"),
    entry("b", "2027-01-05", 1, true),
    entry("c", "2027-01-06"),
    entry("d", "2027-01-07"), // hoje, ainda não feito
    entry("e", "2027-01-09"),
    entry("fora", "2027-01-11"),
  ];
  const t = weekTotals("2027-01-04", list, [run("r", "2027-01-04")], "2027-01-07", 300);
  assert.deepEqual([t.planned, t.done, t.adherence, t.incomplete], [5, 2, 67, false]);
  assert.equal(Math.round(t.plannedMinutes), 150);
  assert.equal(Math.round(t.doneMinutes), 25 + 30); // corrida medida + previsto do marcado à mão
  assert.equal(weekTotals("2027-01-04", list, [], "2027-01-04", 300).adherence, 100); // só o marcado
  assert.equal(weekTotals("2027-02-01", list, [], "2027-01-07", 300).adherence, null);
});

test("an athlete with a coach may only bring forward workouts of the next 7 days", () => {
  const today = "2027-01-04";
  assert.ok(athleteMayMove("2027-01-06", "2027-01-04", today));
  assert.ok(!athleteMayMove("2027-01-06", "2027-01-07", today));
  assert.ok(!athleteMayMove("2027-01-06", "2027-01-03", today));
  assert.ok(!athleteMayMove("2027-01-12", "2027-01-05", today));
  // Desfazer: só até o dia que o treinador marcou.
  assert.ok(athleteMayMove("2027-01-04", "2027-01-06", today, "2027-01-06"));
  assert.ok(!athleteMayMove("2027-01-04", "2027-01-07", today, "2027-01-06"));
  assert.ok(!athleteMayMove("2027-01-03", "2027-01-03", today, "2027-01-06"));
});
