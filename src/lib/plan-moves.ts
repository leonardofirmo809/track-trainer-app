// Treinos adiantados pelo atleta. A prescrição não muda: o payload guarda só a data
// original e a nova. Datas em AAAA-MM-DD. Sem banco, rede ou dependências.
import { planCount, releasedPhase } from "./plan-phase-release.ts";

export type PlanMove = { from: string; to: string; code: string; phase: number };

const DAYS = ["DOM", "SEG", "TER", "QUA", "QUI", "SEX", "SAB"] as const;
type Day = (typeof DAYS)[number];
type Weeks<S> = { days: Record<Day, S | null> }[];

/** Quantos dias à frente o atleta pode escolher um treino para adiantar. */
export const ADVANCE_WINDOW_DAYS = 7;
/** Até quantos dias atrás uma corrida pode ser ligada a um treino futuro. */
export const RUN_LOOKBACK_DAYS = 2;
/** Depois disso o registro não aparece em nenhuma tela. */
const KEEP_DAYS = 35;

export const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const daysBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000;
const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

export const todayInBrazil = () =>
  new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });

/** Segunda-feira da semana 1. `start` é uma data ou um instante ISO. */
export function planMonday(start: string): string {
  const day =
    start.length === 10
      ? start
      : new Date(start).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
  return addDays(day, -((weekday(day) + 6) % 7));
}

/** Mudanças do plano atual; as de um plano anterior não valem mais. */
export function planMoves(payload: unknown, planType: string | null | undefined): PlanMove[] {
  const list = (payload as { movedWorkouts?: unknown } | null | undefined)?.movedWorkouts;
  if (!Array.isArray(list)) return [];
  const phase = Math.min(releasedPhase(payload, planType), planCount(planType));
  const isDate = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
  return (list as PlanMove[]).filter(
    (m) =>
      isDate(m?.from) &&
      isDate(m?.to) &&
      m.to < m.from &&
      typeof m.code === "string" &&
      m.phase === phase,
  );
}

export const movedDate = (moves: PlanMove[], from: string, code: string | undefined) =>
  moves.find((m) => m.from === from && m.code === code)?.to ?? from;

export type PlanDay<S> = { session: S; from: string };

/**
 * Treino de um dia, já com as mudanças. Uma mudança só vale enquanto o mesmo
 * treino ainda está na data original: se a planilha mudou, ela é ignorada.
 */
export function planDay<S extends { code: string }>(
  weeks: Weeks<S>,
  start: string,
  moves: PlanMove[],
  date: string,
): PlanDay<S> | null {
  const monday = planMonday(start);
  const prescribed = (day: string): S | null => {
    const elapsed = daysBetween(monday, day);
    if (elapsed < 0 || weeks.length === 0) return null;
    return weeks[Math.floor(elapsed / 7) % weeks.length].days[DAYS[weekday(day)]] ?? null;
  };
  for (const m of moves) {
    const session = m.to === date ? prescribed(m.from) : null;
    if (session?.code === m.code) return { session, from: m.from };
  }
  const session = prescribed(date);
  return session && movedDate(moves, date, session.code) === date ? { session, from: date } : null;
}

export type Advanceable<S> = PlanDay<S> & { date: string; options: string[] };

/**
 * Treinos dos próximos dias e, para cada um, os dias livres antes dele. `since`
 * antes de hoje só serve para ligar a um treino uma corrida que já aconteceu.
 */
export function advanceable<S extends { code: string }>(
  weeks: Weeks<S>,
  start: string,
  moves: PlanMove[],
  today: string,
  since = today,
): Advanceable<S>[] {
  const monday = planMonday(start);
  const first = monday > since ? monday : since;
  const free: string[] = [];
  const out: Advanceable<S>[] = [];
  for (let date = first; date <= addDays(today, ADVANCE_WINDOW_DAYS); date = addDays(date, 1)) {
    const day = planDay(weeks, start, moves, date);
    if (!day) free.push(date);
    else if (date >= today) out.push({ ...day, date, options: [...free] });
  }
  return out;
}

/** Mudanças que ainda dá para desfazer: a data original não passou e está livre. */
export function undoableMoves<S extends { code: string }>(
  weeks: Weeks<S>,
  start: string,
  moves: PlanMove[],
  today: string,
): PlanMove[] {
  return moves.filter(
    (m) =>
      m.from >= today &&
      planDay(weeks, start, moves, m.to)?.from === m.from &&
      !planDay(weeks, start, moves, m.from),
  );
}

export type PlanState<S> = {
  weeks: Weeks<S>;
  start: string;
  moves: PlanMove[];
  today: string;
  phase: number;
  /** Ver advanceable. */
  since?: string;
};

/**
 * Nova lista de mudanças, ou null se não for permitido. `to` igual a `from` desfaz.
 * `date` é o dia em que o treino estava.
 */
export function moveWorkout<S extends { code: string }>(
  input: PlanState<S>,
  from: string,
  to: string,
): { moves: PlanMove[]; date: string; code: string } | null {
  const { weeks, start, moves, today, phase, since } = input;
  const others = moves.filter((m) => m.from !== from && m.from >= addDays(today, -KEEP_DAYS));
  if (to === from) {
    const undone = undoableMoves(weeks, start, moves, today).find((m) => m.from === from);
    return undone ? { moves: others, date: undone.to, code: undone.code } : null;
  }
  const item = advanceable(weeks, start, moves, today, since).find((a) => a.from === from);
  if (!item?.options.includes(to)) return null;
  const { code } = item.session;
  return { moves: [...others, { from, to, code, phase }], date: item.date, code };
}

/** Treino enviado (`key` = "<plano>:<código>") que mudou de dia no Garmin Connect. */
export type GarminDayChange = { date: string; key: string; newDate: string };

/**
 * Aplica as mudanças feitas no Garmin com as mesmas regras do botão. As que não
 * são permitidas (adiar, dia ocupado) ficam de fora e a planilha não muda.
 */
export function applyGarminDays<S extends { code: string }>(
  state: PlanState<S>,
  changes: GarminDayChange[],
  planType: string,
): { moves: PlanMove[]; accepted: GarminDayChange[] } {
  let { moves } = state;
  const accepted: GarminDayChange[] = [];
  // Do dia mais próximo para o mais distante: um treino pode ocupar o lugar que o outro deixou.
  for (const change of [...changes].sort((a, b) => a.newDate.localeCompare(b.newDate))) {
    const at = (date: string) => {
      const day = planDay(state.weeks, state.start, moves, date);
      return day && `${planType}:${day.session.code}` === change.key ? day : null;
    };
    const current = at(change.date);
    if (current) {
      const result = moveWorkout({ ...state, moves }, current.from, change.newDate);
      if (!result) continue;
      moves = result.moves;
      accepted.push(change);
    } else if (at(change.newDate)) accepted.push(change); // a planilha já acompanhou
  }
  return { moves, accepted };
}

/** Corrida sem treino previsto no dia: o próximo treino ainda por fazer pode ser ela. */
export function runWithoutWorkout<S extends { code: string }>(
  state: PlanState<S>,
  runDates: string[],
): { date: string; item: Advanceable<S> } | null {
  const since = addDays(state.today, -RUN_LOOKBACK_DAYS);
  for (const date of [...new Set(runDates)].sort().reverse()) {
    if (date < since || date > state.today) continue;
    const item = advanceable(state.weeks, state.start, state.moves, state.today, date).find((a) =>
      a.options.includes(date),
    );
    if (item) return { date, item };
  }
  return null;
}
