// Resultados: o previsto (planilha ou calendário) ao lado do que foi corrido, por
// semana. Sem banco nem rede. Datas em AAAA-MM-DD.
import type { CompletedRun } from "./garmin-activities.ts";
import { addDays, planDay, planMonday, type PlanMove } from "./plan-moves.ts";
import type { CalendarWorkout } from "./training-calendar.ts";
import {
  isExtra,
  type Criteria,
  outcomeOf,
  type LinkedRun,
  type OutcomeStatus,
  type Prescribed,
} from "./training-match.ts";

export type PlannedVolume = { minutes: number | null; meters: number | null };
export type PlannedWorkout = PlannedVolume & {
  name: string;
  /** Data original de um treino adiantado. */
  from: string | null;
  status: OutcomeStatus;
  /** Dia da corrida deste treino, quando foi outro. */
  ranOn: string | null;
};
export type ResultStatus =
  | "done"
  | "partial"
  | "missed"
  /** Há corrida no dia sem dizer de qual treino é. */
  | "review"
  | "today"
  | "upcoming"
  /** Corrida fora do previsto. */
  | "extra"
  /** Corrida de um treino previsto para outro dia. */
  | "otherDay"
  /** Sem corrida, mas elas ainda não chegavam nesse dia, ou quem vê não tem permissão. */
  | "unknown";
export type ResultDay = {
  date: string;
  status: ResultStatus;
  planned: PlannedWorkout[];
  runs: LinkedRun[];
};
export type ResultWeek = {
  monday: string;
  /** Do dia mais recente para o mais antigo. */
  days: ResultDay[];
  done: number;
  /** Treinos da semana, fora os sem informação. */
  total: number;
  extras: number;
  meters: number;
  seconds: number;
};

export const RESULT_WEEKS = 4;
export const resultsSince = (today: string) => addDays(planMonday(today), -7 * (RESULT_WEEKS - 1));

export type PlanInput = {
  /** "10km", "21km"... */
  type: string;
  weeks: Parameters<typeof planDay<{ code: string; name: string }>>[0];
  start: string;
  end: string | null;
  moves: PlanMove[];
  /** Minutos, metros e, se houver, as etapas de um treino na sua data original. */
  detail(
    from: string,
    session: { code: string; name: string },
  ): PlannedVolume & { measure: Prescribed["measure"]; workout?: CalendarWorkout };
};

/**
 * Treino da planilha num dia, só do ciclo atual: antes dele a planilha era outra.
 * O cálculo do dia é o mesmo da página inicial do atleta.
 */
function planWorkout(plan: PlanInput, today: string, date: string): Prescribed | null {
  const monday = planMonday(plan.start);
  const length = plan.weeks.length * 7;
  const elapsed = (Date.parse(today) - Date.parse(monday)) / 86_400_000;
  const cycle = addDays(monday, Math.max(0, Math.floor(elapsed / length)) * length);
  const firstDay =
    plan.start.length === 10
      ? plan.start
      : new Date(plan.start).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
  if (date < cycle || (plan.end && date > plan.end)) return null;
  const day = planDay(plan.weeks, plan.start, plan.moves, date);
  if (!day || day.from < firstDay) return null;
  const { code, name } = day.session;
  return {
    ref: `plan:${plan.type}:${day.from}:${code}`,
    planKey: `${plan.type}:${code}`,
    date,
    name,
    from: day.from === date ? null : day.from,
    completed: false,
    source: "plan",
    ...plan.detail(day.from, day.session),
  };
}

/**
 * O previsto de cada dia. Semana com treino no calendário segue só o calendário: ele
 * pode ter sido montado a partir da planilha, e somar os dois contaria em dobro.
 */
export function prescribed(input: {
  plan: PlanInput | null;
  calendar: Prescribed[];
  today: string;
  from: string;
  to: string;
}): Prescribed[] {
  const { plan, calendar, today, from, to } = input;
  const inCalendar = new Set(calendar.map((c) => planMonday(c.date)));
  const out: Prescribed[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) {
    out.push(...calendar.filter((c) => c.date === date));
    const item = plan && !inCalendar.has(planMonday(date)) ? planWorkout(plan, today, date) : null;
    if (item) out.push(item);
  }
  return out;
}

function dayStatus(
  date: string,
  today: string,
  planned: PlannedWorkout[],
  runs: LinkedRun[],
): ResultStatus {
  if (planned.length === 0) return runs.some(isExtra) ? "extra" : "otherDay";
  const has = (s: OutcomeStatus) => planned.some((p) => p.status === s);
  if (planned.every((p) => p.status === "done" || p.status === "partial"))
    return has("partial") ? "partial" : "done";
  if (has("review")) return "review";
  if (has("planned")) return date > today ? "upcoming" : "today";
  return has("missed") ? "missed" : "unknown";
}

export function buildResults(input: {
  today: string;
  items: Prescribed[];
  runs: LinkedRun[];
  /** Desde quando as corridas chegam; nulo = não chegam (ou quem vê não pode). */
  receivingSince: string | null;
  criteria: Criteria;
}): ResultWeek[] {
  const { today, items, runs, receivingSince, criteria } = input;
  const weeks: ResultWeek[] = [];
  for (let w = 0; w < RESULT_WEEKS; w++) {
    const monday = addDays(planMonday(today), -7 * w);
    const week: ResultWeek = {
      monday,
      days: [],
      done: 0,
      total: 0,
      extras: 0,
      meters: 0,
      seconds: 0,
    };
    for (let date = addDays(monday, 6); date >= monday; date = addDays(date, -1)) {
      const dayRuns = runs.filter((r) => r.date === date);
      const planned = items
        .filter((i) => i.date === date)
        .map((i): PlannedWorkout => {
          const { status, run } = outcomeOf(i, runs, today, receivingSince, criteria);
          return {
            name: i.name,
            minutes: i.minutes,
            meters: i.meters,
            from: i.from,
            status,
            ranOn: run && run.date !== date ? run.date : null,
          };
        });
      if (planned.length === 0 && dayRuns.length === 0) continue;
      week.days.push({
        date,
        status: dayStatus(date, today, planned, dayRuns),
        planned,
        runs: dayRuns,
      });
      week.done += planned.filter((p) => p.status === "done" || p.status === "partial").length;
      week.total += planned.filter((p) => p.status !== "unknown").length;
      week.extras += dayRuns.filter(isExtra).length;
      for (const r of dayRuns) {
        week.meters += r.distanceMeters ?? 0;
        week.seconds += r.durationSeconds;
      }
    }
    if (week.days.length > 0) weeks.push(week);
  }
  return weeks;
}

/** Resumo do período. O treino de hoje e os próximos só contam depois de feitos. */
export function resultTotals(weeks: ResultWeek[]) {
  const totals = { done: 0, due: 0, runs: 0, meters: 0, seconds: 0, pacedSeconds: 0 };
  for (const week of weeks) {
    totals.meters += week.meters;
    totals.seconds += week.seconds;
    for (const day of week.days) {
      totals.runs += day.runs.length;
      for (const r of day.runs) if (r.distanceMeters) totals.pacedSeconds += r.durationSeconds;
      for (const p of day.planned) {
        const done = p.status === "done" || p.status === "partial";
        if (done) totals.done++;
        if (done || p.status === "missed") totals.due++;
      }
    }
  }
  return totals;
}

export type StudentRuns = {
  studentId: string;
  studentName: string;
  runs: number;
  meters: number;
  seconds: number;
  last: string;
  /** Relógio de cada corrida, para o crédito. */
  devices: (string | null)[];
};

/** Um resumo por aluno, com quem correu por último primeiro. */
export function runsByStudent(
  runs: (Omit<CompletedRun, "id"> & { studentId: string; studentName: string })[],
): StudentRuns[] {
  const out = new Map<string, StudentRuns>();
  for (const r of runs) {
    const s = out.get(r.studentId) ?? {
      studentId: r.studentId,
      studentName: r.studentName,
      runs: 0,
      meters: 0,
      seconds: 0,
      last: r.date,
      devices: [],
    };
    s.runs++;
    s.devices.push(r.device ?? null);
    s.meters += r.distanceMeters ?? 0;
    s.seconds += r.durationSeconds;
    if (r.date > s.last) s.last = r.date;
    out.set(r.studentId, s);
  }
  return [...out.values()].sort(
    (a, b) => b.last.localeCompare(a.last) || a.studentName.localeCompare(b.studentName),
  );
}

export function hoursText(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  return minutes < 60
    ? `${minutes} min`
    : `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}`;
}

export function paceText(seconds: number, meters: number): string {
  if (meters < 100) return "—";
  const total = Math.round(seconds / (meters / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}/km`;
}
