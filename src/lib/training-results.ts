// Resultados: o previsto (planilha ou calendário) ao lado do que foi corrido, por
// semana. Sem banco nem rede. Datas em AAAA-MM-DD.
import type { CompletedRun } from "./garmin-activities.ts";
import { addDays, planDay, planMonday, type PlanMove } from "./plan-moves.ts";

export type PlannedVolume = { minutes: number | null; meters: number | null };
export type PlannedWorkout = PlannedVolume & {
  name: string;
  /** Data original de um treino adiantado. */
  from: string | null;
  /** Tem corrida no dia ou foi marcado à mão como feito. */
  done: boolean;
};
export type ResultStatus =
  | "done"
  | "missed"
  | "today"
  | "upcoming"
  /** Corrida em dia sem treino. */
  | "extra"
  /** Sem corrida, mas elas ainda não chegavam nesse dia, ou quem vê não tem permissão. */
  | "unknown";
export type ResultDay = {
  date: string;
  status: ResultStatus;
  planned: PlannedWorkout[];
  runs: CompletedRun[];
};
export type ResultWeek = {
  monday: string;
  /** Do dia mais recente para o mais antigo. */
  days: ResultDay[];
  done: number;
  /** Treinos da semana, fora os dias sem informação. */
  total: number;
  meters: number;
  seconds: number;
};

export const RESULT_WEEKS = 4;
export const resultsSince = (today: string) => addDays(planMonday(today), -7 * (RESULT_WEEKS - 1));

export type PlanInput = {
  weeks: Parameters<typeof planDay<{ code: string; name: string }>>[0];
  start: string;
  end: string | null;
  moves: PlanMove[];
  volume(from: string, session: { code: string; name: string }): PlannedVolume;
};
export type CalendarInput = PlannedVolume & {
  date: string;
  name: string;
  from: string | null;
  completed: boolean;
};

/**
 * Treinos da planilha por dia, só do ciclo atual: antes dele a planilha era outra.
 * O cálculo do dia é o mesmo da página inicial do atleta.
 */
function planWorkouts(plan: PlanInput, today: string, date: string): CalendarInput[] {
  const monday = planMonday(plan.start);
  const length = plan.weeks.length * 7;
  const elapsed = (Date.parse(today) - Date.parse(monday)) / 86_400_000;
  const cycle = addDays(monday, Math.max(0, Math.floor(elapsed / length)) * length);
  const firstDay =
    plan.start.length === 10
      ? plan.start
      : new Date(plan.start).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
  if (date < cycle || (plan.end && date > plan.end)) return [];
  const day = planDay(plan.weeks, plan.start, plan.moves, date);
  if (!day || day.from < firstDay) return [];
  return [
    {
      date,
      name: day.session.name,
      from: day.from === date ? null : day.from,
      completed: false,
      ...plan.volume(day.from, day.session),
    },
  ];
}

export function buildResults(input: {
  today: string;
  plan: PlanInput | null;
  calendar: CalendarInput[];
  runs: CompletedRun[];
  /** Desde quando as corridas chegam; nulo = não chegam (ou quem vê não pode). */
  receivingSince: string | null;
}): ResultWeek[] {
  const { today, plan, calendar, runs, receivingSince } = input;
  const weeks: ResultWeek[] = [];
  for (let w = 0; w < RESULT_WEEKS; w++) {
    const monday = addDays(planMonday(today), -7 * w);
    const sunday = addDays(monday, 6);
    // Semana com treino no calendário segue o calendário: ele pode ter sido montado
    // a partir da planilha, e somar os dois contaria cada treino duas vezes.
    const useCalendar = calendar.some((c) => c.date >= monday && c.date <= sunday);
    const week: ResultWeek = { monday, days: [], done: 0, total: 0, meters: 0, seconds: 0 };
    for (let date = sunday; date >= monday; date = addDays(date, -1)) {
      const source = useCalendar
        ? calendar.filter((c) => c.date === date)
        : plan
          ? planWorkouts(plan, today, date)
          : [];
      const dayRuns = runs.filter((r) => r.date === date);
      if (source.length === 0 && dayRuns.length === 0) continue;

      // Cada corrida vale por um treino; os marcados à mão não gastam corrida.
      let left = dayRuns.length;
      const planned = source.map(({ date: _, completed, ...p }) => ({
        ...p,
        done: completed || left-- > 0,
      }));
      const status: ResultStatus =
        planned.length === 0
          ? "extra"
          : planned.every((p) => p.done)
            ? "done"
            : date > today
              ? "upcoming"
              : date === today
                ? "today"
                : receivingSince && date >= receivingSince
                  ? "missed"
                  : "unknown";
      week.days.push({ date, status, planned, runs: dayRuns });
      const done = planned.filter((p) => p.done).length;
      week.done += done;
      week.total += status === "unknown" ? done : planned.length;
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
        if (p.done) totals.done++;
        if (p.done || day.status === "missed") totals.due++;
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
