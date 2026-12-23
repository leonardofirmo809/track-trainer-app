// Run with: node --test tests/unit
import assert from "node:assert/strict";
import { test } from "node:test";
import { runDays } from "../../src/lib/garmin-activities.ts";
import {
  advanceable,
  applyGarminDays,
  moveWorkout,
  planDay,
  planMoves,
  runWithoutWorkout,
  undoableMoves,
  type PlanMove,
} from "../../src/lib/plan-moves.ts";

// Semana 1 começa na segunda 21/12/2026. Treinos na terça, sexta (25) e domingo.
const week = (n: number) => ({
  days: {
    SEG: null,
    TER: { code: `A${n}` },
    QUA: null,
    QUI: null,
    SEX: { code: `B${n}` },
    SAB: null,
    DOM: { code: `C${n}` },
  },
});
const weeks = [1, 2, 3, 4].map(week);
const start = "2026-12-21";
const state = (moves: PlanMove[], today = "2026-12-23") => ({
  weeks,
  start,
  moves,
  today,
  phase: 1,
});
const day = (moves: PlanMove[], date: string) =>
  planDay(weeks, start, moves, date)?.session.code ?? null;

test("the 25th is done on the 24th: the day moves and the 25th is free", () => {
  const result = moveWorkout(state([]), "2026-12-25", "2026-12-24")!;
  assert.deepEqual(result, {
    moves: [{ from: "2026-12-25", to: "2026-12-24", code: "B1", phase: 1 }],
    date: "2026-12-25",
    code: "B1",
  });
  assert.equal(day(result.moves, "2026-12-24"), "B1");
  assert.equal(day(result.moves, "2026-12-25"), null);
  assert.equal(day(result.moves, "2026-12-27"), "C1");
  assert.equal(planDay(weeks, start, result.moves, "2026-12-24")?.from, "2026-12-25");
});

test("only to a free day, from today on, and never later", () => {
  const to = (from: string, date: string, today?: string) =>
    moveWorkout(state([], today), from, date);
  assert.equal(to("2026-12-25", "2026-12-22"), null); // passado
  assert.equal(to("2026-12-25", "2026-12-26"), null); // depois
  assert.equal(to("2026-12-27", "2026-12-25"), null); // já tem treino
  assert.equal(to("2026-12-24", "2026-12-23"), null); // dia sem treino
  assert.equal(to("2027-01-01", "2026-12-24"), null); // longe demais
  assert.ok(to("2026-12-27", "2026-12-26"));
  // Um dia que ficou livre pode receber o treino seguinte.
  const first = to("2026-12-25", "2026-12-24")!;
  assert.ok(moveWorkout(state(first.moves), "2026-12-27", "2026-12-25"));
});

test("a plan that has not started cannot be brought before its first Monday", () => {
  assert.deepEqual(
    advanceable(weeks, "2026-12-28", [], "2026-12-23").map((a) => [a.from, a.options]),
    [["2026-12-29", ["2026-12-28"]]],
  );
});

test("move again, then undo", () => {
  const first = moveWorkout(state([]), "2026-12-25", "2026-12-24")!;
  const again = moveWorkout(state(first.moves), "2026-12-25", "2026-12-23")!;
  assert.equal(again.date, "2026-12-24");
  assert.equal(again.moves.length, 1);
  assert.deepEqual(moveWorkout(state(again.moves), "2026-12-25", "2026-12-25"), {
    moves: [],
    date: "2026-12-23",
    code: "B1",
  });
  assert.equal(moveWorkout(state([]), "2026-12-25", "2026-12-25"), null);
  // A data original já passou, ou foi ocupada por outro treino.
  assert.deepEqual(undoableMoves(weeks, start, first.moves, "2026-12-26"), []);
  const both = moveWorkout(state(first.moves), "2026-12-27", "2026-12-25")!;
  assert.deepEqual(
    undoableMoves(weeks, start, both.moves, "2026-12-23").map((m) => m.from),
    ["2026-12-27"],
  );
});

test("a move is ignored when the plan changed, and dropped with the phase", () => {
  const stale = [{ from: "2026-12-25", to: "2026-12-24", code: "OUTRO", phase: 1 }];
  assert.equal(day(stale, "2026-12-24"), null);
  assert.equal(day(stale, "2026-12-25"), "B1");
  const payload = {
    currentPhase: 2,
    movedWorkouts: [...stale, { ...stale[0], phase: 2 }, null, 7],
  };
  assert.deepEqual(planMoves(payload, "10km"), [{ ...stale[0], phase: 2 }]);
  assert.deepEqual(planMoves(null, "10km"), []);
});

test("planned x done: the run of the 24th matches the workout of the 25th", () => {
  const sessions = [
    { dayCode: "SEX", workoutType: "Longão", workout: { code: "B1" }, planned: null },
  ];
  const run = {
    id: "r",
    date: "2026-12-24",
    durationSeconds: 1800,
    distanceMeters: 5000,
    avgHeartRate: null,
    manual: false,
  };
  const moves = [{ from: "2026-12-25", to: "2026-12-24", code: "B1", phase: 1 }];
  const days = runDays([{ weekNum: 1, sessions }], [run], start, "2026-12-26", moves);
  assert.equal(days.length, 1);
  assert.equal(days[0].planned?.from, "2026-12-25");
  assert.deepEqual(days[0].runs, [run]);
});

test("a date changed on Garmin follows the same rules as the button", () => {
  const apply = (moves: PlanMove[], ...changes: [string, string, string][]) => {
    const result = applyGarminDays(
      state(moves),
      changes.map(([date, code, newDate]) => ({ date, key: `10km:${code}`, newDate })),
      "10km",
    );
    return [result.moves.map((m) => `${m.from}>${m.to}`), result.accepted.length];
  };
  assert.deepEqual(apply([], ["2026-12-25", "B1", "2026-12-24"]), [["2026-12-25>2026-12-24"], 1]);
  assert.deepEqual(apply([], ["2026-12-25", "B1", "2026-12-26"]), [[], 0]); // adiou
  assert.deepEqual(apply([], ["2026-12-27", "C1", "2026-12-25"]), [[], 0]); // dia ocupado
  assert.deepEqual(apply([], ["2026-12-25", "X9", "2026-12-24"]), [[], 0]); // outra planilha
  // O segundo ocupa o dia que o primeiro deixou, em qualquer ordem.
  assert.deepEqual(
    apply([], ["2026-12-27", "C1", "2026-12-25"], ["2026-12-25", "B1", "2026-12-24"]),
    [["2026-12-25>2026-12-24", "2026-12-27>2026-12-25"], 2],
  );
  // Voltou para a data original no Garmin: desfaz.
  const moved = moveWorkout(state([]), "2026-12-25", "2026-12-24")!.moves;
  assert.deepEqual(apply(moved, ["2026-12-24", "B1", "2026-12-25"]), [[], 1]);
  // A planilha já tinha acompanhado; falta só o registro do envio.
  assert.deepEqual(apply(moved, ["2026-12-25", "B1", "2026-12-24"]), [
    ["2026-12-25>2026-12-24"],
    1,
  ]);
});

test("a run on a free day is offered to the next workout, even one or two days later", () => {
  const match = (runs: string[], today?: string) => {
    const found = runWithoutWorkout(state([], today), runs);
    return found && [found.date, found.item.session.code];
  };
  assert.deepEqual(match(["2026-12-24"], "2026-12-24"), ["2026-12-24", "B1"]);
  assert.deepEqual(match(["2026-12-24"], "2026-12-25"), ["2026-12-24", "B1"]);
  assert.equal(match(["2026-12-22"]), null); // dia com treino
  assert.equal(match(["2026-12-21"], "2026-12-24"), null); // antiga demais
  // Já passou do dia 25: o treino de sexta não pode mais mudar, o de domingo sim.
  assert.deepEqual(match(["2026-12-24"], "2026-12-26"), ["2026-12-24", "C1"]);
  // Ligar a corrida de ontem só com a data liberada.
  assert.equal(moveWorkout(state([], "2026-12-25"), "2026-12-25", "2026-12-24"), null);
  assert.ok(
    moveWorkout({ ...state([], "2026-12-25"), since: "2026-12-24" }, "2026-12-25", "2026-12-24"),
  );
});
