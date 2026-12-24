// Run with: node --test tests/unit
// Previsto x realizado por semana. Dados sintéticos.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildResults,
  hoursText,
  paceText,
  resultTotals,
  runsByStudent,
  type PlanInput,
} from "../../src/lib/training-results.ts";

const run = (id: string, date: string, meters: number | null = 5000) => ({
  id,
  date,
  durationSeconds: 1800,
  distanceMeters: meters,
  avgHeartRate: null,
  manual: false,
});
const none = { DOM: null, SEG: null, TER: null, QUA: null, QUI: null, SEX: null, SAB: null };
const s = (code: string) => ({ code, name: `Treino ${code}` });
const week = { days: { ...none, SEG: s("A"), QUA: s("B"), SEX: s("C") } };
const plan: PlanInput = {
  weeks: [week, week, week, week],
  start: "2026-12-14", // segunda
  end: null,
  moves: [],
  volume: () => ({ minutes: 30, meters: 5000 }),
};
const base = { today: "2026-12-23", plan, calendar: [], runs: [], receivingSince: "2026-12-16" };
const statuses = (weeks: ReturnType<typeof buildResults>) =>
  Object.fromEntries(weeks.flatMap((w) => w.days.map((d) => [d.date, d.status])));

test("each day says what happened, and days before the connection are not failures", () => {
  const weeks = buildResults({
    ...base,
    runs: [run("1", "2026-12-18"), run("2", "2026-12-19"), run("3", "2026-12-21")],
  });
  assert.deepEqual(statuses(weeks), {
    "2026-12-25": "upcoming",
    "2026-12-23": "today",
    "2026-12-21": "done",
    "2026-12-19": "extra",
    "2026-12-18": "done",
    "2026-12-16": "missed",
    "2026-12-14": "unknown",
  });
  assert.deepEqual(
    weeks.map((w) => [w.monday, w.done, w.total, w.meters]),
    [
      ["2026-12-21", 1, 3, 5000],
      ["2026-12-14", 1, 2, 10000],
    ],
  );
  const totals = resultTotals(weeks);
  assert.equal(totals.done, 2);
  assert.equal(totals.due, 3);
  assert.equal(totals.runs, 3);
});

test("without access to runs nothing is called missed", () => {
  const weeks = buildResults({ ...base, receivingSince: null });
  assert.ok(!Object.values(statuses(weeks)).includes("missed"));
  assert.equal(resultTotals(weeks).due, 0);
});

test("a workout brought forward counts on the new day only", () => {
  const moves = [{ from: "2026-12-25", to: "2026-12-22", code: "C", phase: 1 }];
  const weeks = buildResults({
    ...base,
    plan: { ...plan, moves },
    runs: [run("1", "2026-12-22")],
  });
  const days = weeks[0].days;
  assert.equal(
    days.find((d) => d.date === "2026-12-25"),
    undefined,
  );
  assert.equal(days.find((d) => d.date === "2026-12-22")?.status, "done");
  assert.equal(days.find((d) => d.date === "2026-12-22")?.planned[0].from, "2026-12-25");
});

test("a week with calendar workouts ignores the plan; one run covers one workout", () => {
  const item = { name: "Rodagem", from: null, minutes: null, meters: null };
  const weeks = buildResults({
    ...base,
    calendar: [
      { ...item, date: "2026-12-22", completed: true },
      { ...item, date: "2026-12-22", completed: false },
      { ...item, date: "2026-12-22", completed: false },
    ],
    runs: [run("1", "2026-12-22")],
  });
  assert.equal(weeks[0].days.length, 1);
  assert.deepEqual(
    weeks[0].days[0].planned.map((p) => p.done),
    [true, true, false],
  );
  assert.equal(weeks[0].days[0].status, "missed");
  assert.equal(weeks[1].monday, "2026-12-14"); // a outra semana segue a planilha
});

test("the plan covers only the current cycle, from its start to its end", () => {
  const dates = (p: Partial<PlanInput>, today = base.today) =>
    Object.keys(statuses(buildResults({ ...base, today, plan: { ...plan, ...p } }))).sort();
  assert.equal(dates({ start: "2026-12-16" })[0], "2026-12-16");
  assert.equal(dates({ end: "2026-12-21" }).at(-1), "2026-12-21");
  assert.equal(dates({}, "2027-01-12")[0], "2027-01-11"); // ciclo novo
  assert.deepEqual(dates({ start: "2027-01-04" }), []);
  assert.deepEqual(buildResults({ ...base, plan: null }), []);
});

test("students are grouped, latest run first; texts", () => {
  const list = runsByStudent([
    { ...run("1", "2026-12-20"), studentId: "a", studentName: "Ana" },
    { ...run("2", "2026-12-22", null), studentId: "b", studentName: "Bia" },
    { ...run("3", "2026-12-18"), studentId: "a", studentName: "Ana" },
  ]);
  assert.deepEqual(
    list.map((x) => [x.studentId, x.runs, x.meters, x.last]),
    [
      ["b", 1, 0, "2026-12-22"],
      ["a", 2, 10000, "2026-12-20"],
    ],
  );
  assert.equal(hoursText(5400), "1h30");
  assert.equal(hoursText(3599), "1h00");
  assert.equal(paceText(1800, 5000), "6:00/km");
  assert.equal(paceText(1800, 0), "—");
});
