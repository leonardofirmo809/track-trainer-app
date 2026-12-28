// Run with: node --test tests/unit
// Corridas para revisar: classificação, dúvidas de treino e filtros. Dados sintéticos.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { CompletedRun } from "../../src/lib/completed-run.ts";
import {
  decisionText,
  linkIssues,
  matchesFilter,
  mergeIssues,
  overlapKind,
  reviewDecision,
  reviewIssue,
  type ReviewIssue,
} from "../../src/lib/run-review.ts";
import {
  DEFAULT_CRITERIA as criteria,
  matchRuns,
  type Prescribed,
  type SavedLink,
} from "../../src/lib/training-match.ts";

const run = (id: string, date = "2026-12-21", minutes = 30, meters: number | null = 5000) => ({
  id,
  date,
  durationSeconds: minutes * 60,
  distanceMeters: meters,
  avgHeartRate: null,
  manual: false,
  planned: null,
});
const workout = (ref: string, date = "2026-12-21"): Prescribed => ({
  ref,
  planKey: null,
  date,
  from: null,
  name: `Treino ${ref}`,
  minutes: 30,
  meters: 5000,
  measure: "time",
  completed: false,
  source: "calendar",
});
const student = { id: "s1", name: "Ana" };
const links = (
  items: Prescribed[],
  runs: CompletedRun[],
  saved: SavedLink[] = [],
  later: string[] = [],
) =>
  linkIssues({
    student,
    ...matchRuns(items, runs, saved, criteria),
    from: "2026-12-07",
    today: "2026-12-28",
    receivingSince: "2026-12-01",
    criteria,
    later: new Set(later),
  });

test("almost equal runs at the same time are a likely duplicate; the others just overlap", () => {
  assert.equal(overlapKind(run("a"), run("b", undefined, 31, 5100)), "duplicate");
  assert.equal(overlapKind(run("a"), run("b", undefined, 31, null)), "duplicate");
  assert.equal(overlapKind(run("a"), run("b", undefined, 60, 9400)), "overlap");
  assert.equal(overlapKind(run("a"), run("b", undefined, 30, 4000)), "overlap");
});

test("only real doubts about the workout are listed", () => {
  const one = [workout("cal:1")];
  assert.deepEqual(links(one, [run("a")]), [], "uma corrida e um treino: liga sozinho");
  assert.deepEqual(links([], [run("a")]), [], "sem treino no dia é corrida extra");
  const [issue, ...rest] = links(one, [run("a"), run("b")]);
  assert.equal(rest.length, 0, "um dia, uma dúvida");
  assert.deepEqual(
    [issue.kind, issue.state, issue.runs.map((r) => r.id), issue.workouts],
    ["link", "open", ["a", "b"], ["Treino cal:1"]],
  );
  assert.equal(links([workout("cal:1"), workout("cal:2")], [run("a")])[0].workouts.length, 2);
  const manual: SavedLink = { runId: "a", ref: "cal:1", planned: null, manual: true };
  assert.deepEqual(links(one, [run("a"), run("b")], [manual]), [], "respondida, some");
  const none: SavedLink = { runId: "a", ref: null, planned: null, manual: true };
  assert.deepEqual(links(one, [run("a"), run("b")], [none]), [], "a que sobra liga sozinha");
});

test("a doubt left for later stays so only while it covers every run of the day", () => {
  const day = [run("a"), run("b")];
  assert.equal(links([workout("cal:1")], day, [], ["a", "b"])[0].state, "later");
  assert.equal(links([workout("cal:1")], day, [], ["a"])[0].state, "open", "corrida nova reabre");
});

test("days outside the period are not listed", () => {
  const far = "2026-12-01";
  assert.deepEqual(links([workout("cal:1", far)], [run("a", far), run("b", far)]), []);
});

const overlap = (state: "open" | "later" = "open") =>
  reviewIssue({
    kind: "overlap",
    state,
    studentId: "s1",
    studentName: "Ana",
    run: run("a"),
    other: run("b"),
  });

test("repeated runs come before the doubt about their workout", () => {
  const link = links([workout("cal:1")], [run("a"), run("b")]);
  assert.deepEqual(
    mergeIssues([overlap()], link).map((i) => i.kind),
    ["duplicate"],
  );
  assert.equal(mergeIssues([overlap("later")], link).length, 2);
  const other = link.map((l): ReviewIssue => ({ ...l, studentId: "s2" }));
  assert.equal(mergeIssues([overlap()], other).length, 2, "outro atleta não interfere");
});

test("a version carries time and type only when the viewer may see them", () => {
  const data = {
    started_at: "2026-12-21T09:00:00+00:00",
    local_date: "2026-12-21",
    duration_seconds: 1800,
    distance_meters: 5200,
    avg_heart_rate: null,
    utc_offset_seconds: -10800,
    activity_type: "RUNNING",
    is_manual: true,
  };
  const versions = (extra: object) =>
    reviewIssue({
      kind: "versions",
      state: "open",
      studentId: "s1",
      studentName: "Ana",
      run: { ...run("a"), ...extra },
      versions: [{ id: null, receivedAt: "x", data }],
    }).versions[0].run;
  assert.equal("startedAt" in versions({}), false);
  assert.equal(versions({ startedAt: data.started_at }).startedAt, data.started_at);
});

test("filters by type and by date, both ends included", () => {
  const i = overlap();
  assert.ok(matchesFilter(i, { from: "2026-12-21", to: "2026-12-21", tipo: "duplicate" }));
  assert.ok(!matchesFilter(i, { from: "2026-12-22" }));
  assert.ok(!matchesFilter(i, { to: "2026-12-20" }));
  assert.ok(!matchesFilter(i, { tipo: "versions" }));
});

test("the history says what was decided in plain words", () => {
  const planned = { name: "Longão", date: "2026-12-21" };
  assert.equal(decisionText({ decision: "link", planned }), "Ligou ao treino Longão");
  assert.equal(decisionText({ decision: "link", planned: null }), "Marcou como atividade extra");
  const d = reviewDecision({
    id: 1,
    studentId: "s1",
    studentName: "Ana",
    kind: "overlap",
    decision: "keep_one",
    planned: null,
    at: "x",
    by: null,
    mine: true,
    undoneAt: null,
    undoneBy: null,
    run: run("a"),
    other: run("b", undefined, 60, 9000),
  });
  assert.equal(d.kind, "overlap");
});
