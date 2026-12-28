// Run with: node --test tests/unit
// Previsto x realizado por semana. Dados sintéticos.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildResults,
  hoursText,
  paceText,
  prescribed,
  resultTotals,
  runsByStudent,
  type PlanInput,
} from "../../src/lib/training-results.ts";
import {
  DEFAULT_CRITERIA as std,
  matchRuns,
  outcomeOf,
  weekTotals,
  type Prescribed,
  type SavedLink,
} from "../../src/lib/training-match.ts";
import type { CompletedRun } from "../../src/lib/completed-run.ts";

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
  type: "10km",
  weeks: [week, week, week, week],
  start: "2026-12-14", // segunda
  end: null,
  moves: [],
  detail: () => ({ minutes: 30, meters: 5000, measure: "time" }),
};
type Input = {
  today: string;
  plan: PlanInput | null;
  calendar: Prescribed[];
  runs: CompletedRun[];
  links?: SavedLink[];
  receivingSince: string | null;
};
const base: Input = {
  today: "2026-12-23",
  plan,
  calendar: [],
  runs: [],
  receivingSince: "2026-12-16",
};
const match = ({ links = [], runs, ...i }: Input) =>
  matchRuns(prescribed({ ...i, from: "2026-11-23", to: "2027-01-31" }), runs, links, std);
const build = (input: Input) => buildResults({ ...input, ...match(input), criteria: std });
const cal = (id: string, date: string, patch: Partial<Prescribed> = {}): Prescribed => ({
  ref: `cal:${id}`,
  planKey: null,
  date,
  from: null,
  name: "Rodagem",
  minutes: 30,
  meters: 5000,
  measure: "time",
  completed: false,
  source: "calendar",
  ...patch,
});
const statuses = (weeks: ReturnType<typeof buildResults>) =>
  Object.fromEntries(weeks.flatMap((w) => w.days.map((d) => [d.date, d.status])));

test("each day says what happened, and days before the connection are not failures", () => {
  const weeks = build({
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
  const weeks = build({ ...base, receivingSince: null });
  assert.ok(!Object.values(statuses(weeks)).includes("missed"));
  assert.equal(resultTotals(weeks).due, 0);
});

test("a workout brought forward counts on the new day only", () => {
  const moves = [{ from: "2026-12-25", to: "2026-12-22", code: "C", phase: 1 }];
  const weeks = build({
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

test("a week with calendar workouts ignores the plan; a doubtful run waits for an answer", () => {
  const input = {
    ...base,
    calendar: [
      cal("a", "2026-12-22", { completed: true }),
      cal("b", "2026-12-22"),
      cal("c", "2026-12-22"),
    ],
    runs: [run("1", "2026-12-22")],
  };
  const weeks = build(input);
  assert.equal(weeks[0].days.length, 1);
  assert.deepEqual(
    weeks[0].days[0].planned.map((p) => p.status),
    ["done", "review", "review"],
  );
  assert.equal(weeks[0].days[0].status, "review");
  assert.equal(weeks[1].monday, "2026-12-14"); // a outra semana segue a planilha
  const planned = { date: "2026-12-22", name: "x", minutes: 30, meters: 5000 } as const;
  const chosen = build({
    ...input,
    links: [{ runId: "1", ref: "cal:c", planned: { ...planned, measure: "time" } }],
  });
  assert.deepEqual(
    chosen[0].days[0].planned.map((p) => p.status),
    ["done", "missed", "done"],
  );
});

test("a run is linked by itself only when there is no doubt", () => {
  const refs = (input: Partial<Input>) => match({ ...base, ...input }).runs.map((r) => r.ref);
  const short = { ...run("s", "2026-12-21", 800), durationSeconds: 300 };
  assert.deepEqual(refs({ runs: [run("1", "2026-12-21")] }), ["plan:10km:2026-12-21:A"]);
  assert.deepEqual(refs({ runs: [short] }), [null], "trote curto não cumpre o treino");
  assert.deepEqual(refs({ runs: [run("1", "2026-12-21"), short] }), [null, null], "duas corridas");
  assert.deepEqual(refs({ runs: [run("1", "2026-12-22")] }), [null], "dia sem treino");
  const none = [{ runId: "1", ref: null, planned: null }];
  assert.deepEqual(refs({ runs: [run("1", "2026-12-21")], links: none }), ["none"]);
  const again = match({ ...base, runs: [run("1", "2026-12-21")] });
  const saved = again.created.map(({ runId, item }) => ({ runId, ref: item.ref, planned: item }));
  assert.equal(match({ ...base, runs: [run("1", "2026-12-21")], links: saved }).created.length, 0);
});

test("a second run that also fits puts an automatic link in doubt, whatever came first", () => {
  const planned = {
    date: "2026-12-21",
    name: "Treino A",
    minutes: 30,
    meters: 5000,
    measure: "time" as const,
  };
  const ref = "plan:10km:2026-12-21:A";
  const auto = { runId: "1", ref, planned, manual: false };
  const both = [run("1", "2026-12-21"), run("2", "2026-12-21")];
  const refs = (runs: CompletedRun[], links: SavedLink[]) => {
    const result = match({ ...base, runs, links });
    assert.equal(result.created.length, 0);
    return result.runs.map((r) => r.ref);
  };
  assert.deepEqual(refs(both, [auto]), [null, null]);
  assert.deepEqual(refs([...both].reverse(), [auto]), [null, null]);
  assert.equal(statuses(build({ ...base, runs: both, links: [auto] }))["2026-12-21"], "review");
  assert.deepEqual(refs(both, [{ ...auto, manual: true }]), [ref, null], "a escolha vale");
  const extra = { runId: "2", ref: null, planned: null, manual: true };
  assert.deepEqual(refs(both, [auto, extra]), [ref, "none"], "respondido, o automático volta");
  const jog = { ...run("2", "2026-12-21", 800), durationSeconds: 300 };
  assert.deepEqual(refs([both[0], jog], [auto]), [ref, null], "trote curto não gera dúvida");
});

test("a link survives moving the workout, applying the plan and a new cycle", () => {
  const planned = {
    date: "2026-12-21",
    name: "Treino A",
    minutes: 30,
    meters: 5000,
    measure: "time" as const,
  };
  const runs = [run("1", "2026-12-21")];
  const inCalendar = [{ runId: "1", ref: "cal:a", planned }];
  const moved = build({ ...base, calendar: [cal("a", "2026-12-24")], runs, links: inCalendar });
  assert.deepEqual(statuses(moved)["2026-12-24"], "done");
  assert.deepEqual(statuses(moved)["2026-12-21"], "otherDay");
  assert.equal(moved[0].days[0].planned[0].ranOn, "2026-12-21");
  assert.deepEqual([moved[0].done, moved[0].total, moved[0].extras], [1, 1, 0]);

  const inPlan = [{ runId: "1", ref: "plan:10km:2026-12-21:A", planned }];
  const applied = [cal("a", "2026-12-22", { planKey: "10km:A" }), cal("b", "2026-12-24")];
  assert.equal(match({ ...base, calendar: applied, runs, links: inPlan }).runs[0].ref, "cal:a");
  assert.equal(
    match({ ...base, calendar: [cal("z", "2026-12-24")], runs, links: inPlan }).runs[0].ref,
    null,
    "o calendário não tem esse treino",
  );
  const later = build({ ...base, today: "2027-01-12", runs, links: inPlan });
  assert.equal(statuses(later)["2026-12-21"], "done", "ciclo anterior continua contando");
});

test("partial, manual and extra runs in the weekly summary", () => {
  const items = [
    cal("a", "2026-12-21"),
    cal("b", "2026-12-22", { completed: true }),
    cal("c", "2026-12-23", { minutes: 60, meters: 10000 }),
    cal("d", "2026-12-24"),
    cal("e", "2026-12-26"),
  ];
  const runs = [
    { ...run("1", "2026-12-21"), ref: "cal:a" },
    { ...run("2", "2026-12-23"), ref: "cal:c" },
    { ...run("3", "2026-12-24", 3000), ref: "none" },
    { ...run("4", "2026-12-14"), ref: null },
  ];
  const t = weekTotals("2026-12-21", items, runs, "2026-12-25", "2026-12-01", std);
  assert.deepEqual([t.planned, t.done, t.partial, t.missed, t.extras], [5, 3, 1, 1, 1]);
  assert.deepEqual([t.doneMeters, t.extraMeters, t.doneMinutes], [10000, 3000, 60]);
  assert.equal(t.adherence, 75);
  assert.equal(
    weekTotals("2026-12-21", items, [], "2026-12-25", null, std).adherence,
    100,
    "sem receber corridas ninguém é cobrado",
  );
  const before = weekTotals(
    "2026-12-07",
    [cal("p", "2026-12-08")],
    [],
    "2026-12-25",
    "2026-12-14",
    std,
  );
  assert.equal(before.noData, true, "falta de dado não é zero");
  assert.equal(t.noData, false);
  assert.equal(outcomeOf(items[2], runs, "2026-12-25", null, std).percent, 50);
  const noData = { ...run("9", "2026-12-21", null), ref: "cal:x" };
  const byDistance = cal("x", "2026-12-21", { minutes: null, measure: "distance" });
  assert.deepEqual(outcomeOf(byDistance, [noData], "2026-12-25", null, std).percent, null);
});

test("the plan covers only the current cycle, from its start to its end", () => {
  const dates = (p: Partial<PlanInput>, today = base.today) =>
    Object.keys(statuses(build({ ...base, today, plan: { ...plan, ...p } }))).sort();
  assert.equal(dates({ start: "2026-12-16" })[0], "2026-12-16");
  assert.equal(dates({ end: "2026-12-21" }).at(-1), "2026-12-21");
  assert.equal(dates({}, "2027-01-12")[0], "2027-01-11"); // ciclo novo
  assert.deepEqual(dates({ start: "2027-01-04" }), []);
  assert.deepEqual(build({ ...base, plan: null }), []);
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
