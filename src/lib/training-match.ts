// Qual corrida é de qual treino previsto, e o que isso diz sobre cada treino. Usado
// pelo calendário e por Resultados. Sem banco nem rede. Datas em AAAA-MM-DD.
//
// A Garmin não informa de qual treino enviado a corrida saiu. O vínculo automático
// só acontece quando não há dúvida; nos outros casos a pessoa escolhe.
import { z } from "zod";
import type { CompletedRun } from "./completed-run.ts";
import { addDays, planMonday } from "./plan-moves.ts";
import type { CalendarWorkout } from "./training-calendar.ts";

/** Mínimo e máximo de cada critério; os mesmos da tabela company_training_criteria. */
export const CRITERIA_LIMITS = {
  donePercent: [50, 100],
  matchMin: [10, 100],
  matchMax: [100, 300],
  paceTolerance: [0, 120],
} as const;
const within = ([min, max]: readonly [number, number]) => z.number().int().min(min).max(max);
export const criteriaSchema = z.object({
  /** Cumprido a partir desta % do previsto; abaixo disso, parcial. */
  donePercent: within(CRITERIA_LIMITS.donePercent),
  /** Duração ou distância entre estas % do previsto: pode ser o mesmo treino. */
  matchMin: within(CRITERIA_LIMITS.matchMin),
  matchMax: within(CRITERIA_LIMITS.matchMax),
  /** Segundos por km de diferença que ainda são o ritmo previsto. */
  paceTolerance: within(CRITERIA_LIMITS.paceTolerance),
});
export type Criteria = z.infer<typeof criteriaSchema>;
/** Para quem corre sem assessoria ou enquanto ela não escolhe os seus. */
export const DEFAULT_CRITERIA: Criteria = {
  donePercent: 80,
  matchMin: 50,
  matchMax: 150,
  paceTolerance: 15,
};
/** Distância, em dias, entre a corrida e o treino que se pode ligar a ela. */
export const LINK_DAYS = 7;

export type Prescribed = {
  /** "cal:<id>" ou "plan:<distância>:<data original>:<código>". */
  ref: string;
  /** O mesmo treino nos dois lugares: "10km:T02". */
  planKey: string | null;
  date: string;
  /** Data original de um treino adiantado. */
  from: string | null;
  name: string;
  minutes: number | null;
  meters: number | null;
  /** O que o treino pede: tempo ou distância. É a medida do cumprimento. */
  measure: "time" | "distance";
  /** Marcado à mão como feito. */
  completed: boolean;
  /** past = de um ciclo anterior da planilha, conhecido só pelo vínculo. */
  source: "calendar" | "plan" | "past";
  /** As etapas, quando existem. */
  workout?: CalendarWorkout;
};
/** O que fica gravado com o vínculo: a planilha muda e só guarda o ciclo atual. */
export type LinkSnapshot = Pick<Prescribed, "date" | "name" | "minutes" | "meters" | "measure">;
export type SavedLink = {
  runId: string;
  ref: string | null;
  planned: LinkSnapshot | null;
  /** Escolhido por uma pessoa. Sem isto, foi automático. */
  manual?: boolean;
};

/**
 * ref = treino desta lista; "elsewhere" = treino fora do período carregado; "none" =
 * a pessoa disse que não é de nenhum; null = sem vínculo.
 */
export type LinkedRun = CompletedRun & { ref: string | "elsewhere" | "none" | null };

/** Só o que está no previsto por tempo ou só por distância; o misto conta por tempo. */
export function measureOf(workout: CalendarWorkout): "time" | "distance" {
  const main = workout.sections.filter((s) => s.name === "main").flatMap((s) => s.items);
  const items = main.length ? main : workout.sections.flatMap((s) => s.items);
  return items.length > 0 &&
    items.every((i) => i.kind === "test" || (i.kind === "single" && i.unit === "m"))
    ? "distance"
    : "time";
}

type Amount = Pick<Prescribed, "minutes" | "meters" | "measure">;
const ratios = (p: Amount, run: CompletedRun) => ({
  time: p.minutes ? run.durationSeconds / 60 / p.minutes : null,
  distance: p.meters && run.distanceMeters ? run.distanceMeters / p.meters : null,
});

export function mayMatch(p: Amount, run: CompletedRun, c: Criteria): boolean {
  const { time, distance } = ratios(p, run);
  return [time, distance].some((r) => r !== null && r * 100 >= c.matchMin && r * 100 <= c.matchMax);
}

/** Quanto do previsto foi feito; nulo quando não dá para medir. */
export function percentDone(p: Amount, run: CompletedRun): number | null {
  const { time, distance } = ratios(p, run);
  const ratio = p.measure === "distance" ? (distance ?? time) : (time ?? distance);
  return ratio === null ? null : Math.round(ratio * 100);
}

const planKeyOfRef = (ref: string) => {
  const [kind, distance, , ...code] = ref.split(":");
  return kind === "plan" ? `${distance}:${code.join(":")}` : null;
};

/**
 * Resolve os vínculos gravados e propõe os automáticos (`created`), que quem chama
 * grava. `items` volta com os treinos de ciclos anteriores que ainda têm corrida.
 */
export function matchRuns(
  items: Prescribed[],
  runs: CompletedRun[],
  links: SavedLink[],
  criteria: Criteria,
) {
  const all = [...items];
  const taken = new Set<string>();
  const saved = new Map(links.map((l) => [l.runId, l]));
  // Outra corrida do dia, ainda sem resposta, que também poderia ser a deste treino.
  // O vínculo automático volta a valer quando alguém disser de qual treino ela é.
  const doubtful = (run: CompletedRun, link: SavedLink) =>
    !link.manual &&
    link.planned !== null &&
    runs.some(
      (r) =>
        r.id !== run.id &&
        r.date === run.date &&
        !saved.has(r.id) &&
        mayMatch(link.planned!, r, criteria),
    );
  const resolve = (run: CompletedRun): LinkedRun["ref"] => {
    const link = saved.get(run.id);
    if (!link) return null;
    if (link.ref === null) return "none";
    if (doubtful(run, link)) return null;
    const take = (ref: string) => {
      taken.add(ref);
      return ref;
    };
    if (all.some((i) => i.ref === link.ref)) return take(link.ref);
    if (link.ref.startsWith("cal:") || !link.planned) return "elsewhere";
    // A planilha foi aplicada ao calendário, ou os dias dela mudaram.
    const monday = planMonday(link.planned.date);
    const week = all.filter((i) => planMonday(i.date) === monday);
    const key = planKeyOfRef(link.ref);
    const same = week.find((i) => i.planKey === key && !taken.has(i.ref));
    if (same) return take(same.ref);
    if (week.some((i) => i.source === "calendar")) return null;
    all.push({
      ...link.planned,
      ref: link.ref,
      planKey: key,
      from: null,
      completed: false,
      source: "past",
    });
    return take(link.ref);
  };
  const linked = runs.map((r): LinkedRun => ({ ...r, ref: resolve(r) }));

  const created: { runId: string; item: Prescribed }[] = [];
  for (const run of linked) {
    if (run.ref !== null) continue;
    const day = all.filter((i) => i.date === run.date);
    const sameDay = linked.filter((r) => r.date === run.date && r.ref !== "none");
    if (day.length !== 1 || sameDay.length !== 1) continue;
    if (taken.has(day[0].ref) || !mayMatch(day[0], run, criteria)) continue;
    run.ref = day[0].ref;
    taken.add(run.ref);
    created.push({ runId: run.id, item: day[0] });
  }
  return { items: all, runs: linked, created };
}

/** Corrida que pode ser de um treino, esperando alguém dizer. */
const undecided = (run: LinkedRun) => run.ref === null;
/** Fora do que estava previsto (ou ainda sem resposta). */
export const isExtra = (run: LinkedRun) => run.ref === null || run.ref === "none";

/**
 * review = há corrida sem vínculo no dia; unknown = as corridas ainda não chegavam
 * nesse dia, ou quem vê não tem permissão.
 */
export type OutcomeStatus = "planned" | "done" | "partial" | "missed" | "review" | "unknown";
export type Outcome = { status: OutcomeStatus; run: LinkedRun | null; percent: number | null };

export function outcomeOf(
  item: Amount & Pick<Prescribed, "ref" | "date" | "completed">,
  runs: LinkedRun[],
  today: string,
  receivingSince: string | null,
  criteria: Criteria,
): Outcome {
  const run = runs.find((r) => r.ref === item.ref) ?? null;
  if (run) {
    const percent = percentDone(item, run);
    return {
      status: percent !== null && percent < criteria.donePercent ? "partial" : "done",
      run,
      percent,
    };
  }
  const status = item.completed
    ? "done"
    : runs.some((r) => r.date === item.date && undecided(r))
      ? "review"
      : item.date >= today
        ? "planned"
        : receivingSince && item.date >= receivingSince
          ? "missed"
          : "unknown";
  return { status, run: null, percent: null };
}

export type WeekTotals = {
  planned: number;
  /** Feitos, parciais incluídos. */
  done: number;
  partial: number;
  missed: number;
  plannedMeters: number;
  plannedMinutes: number;
  /** Só das corridas de treinos previstos; as extras ficam à parte. */
  doneMeters: number;
  doneMinutes: number;
  extras: number;
  extraMeters: number;
  extraMinutes: number;
  /** % de feitos entre os feitos e os não feitos; nulo antes do primeiro. */
  adherence: number | null;
  /** Sem dado do que foi feito: as corridas não chegavam nessa semana. Não é zero. */
  noData: boolean;
  /** Algum total ficou de fora por falta de avaliação. */
  incomplete: boolean;
};

/**
 * Cada treino conta na semana dele e cada corrida na semana em que foi corrida.
 * Marcado à mão sem corrida conta como feito, mas não soma distância nem tempo.
 */
export function weekTotals(
  monday: string,
  items: (Amount & Pick<Prescribed, "ref" | "date" | "completed">)[],
  runs: LinkedRun[],
  today: string,
  receivingSince: string | null,
  criteria: Criteria,
): WeekTotals {
  const last = addDays(monday, 6);
  const inWeek = (d: { date: string }) => d.date >= monday && d.date <= last;
  const week = items.filter(inWeek);
  const statuses = week.map((i) => outcomeOf(i, runs, today, receivingSince, criteria).status);
  const count = (...list: OutcomeStatus[]) => statuses.filter((s) => list.includes(s)).length;
  const sum = <T>(list: T[], value: (x: T) => number | null) =>
    list.reduce((a, x) => a + (value(x) ?? 0), 0);
  const weekRuns = runs.filter(inWeek);
  const extra = weekRuns.filter(isExtra);
  const own = weekRuns.filter((r) => !isExtra(r));
  const done = count("done", "partial");
  const missed = count("missed");
  return {
    planned: week.length,
    done,
    partial: count("partial"),
    missed,
    plannedMeters: sum(week, (i) => i.meters),
    plannedMinutes: sum(week, (i) => i.minutes),
    doneMeters: sum(own, (r) => r.distanceMeters),
    doneMinutes: sum(own, (r) => r.durationSeconds / 60),
    extras: extra.length,
    extraMeters: sum(extra, (r) => r.distanceMeters),
    extraMinutes: sum(extra, (r) => r.durationSeconds / 60),
    adherence: done + missed > 0 ? Math.round((done / (done + missed)) * 100) : null,
    noData: weekRuns.length === 0 && done === 0 && (!receivingSince || last < receivingSince),
    incomplete: week.some((i) => i.minutes === null || i.meters === null),
  };
}
