// Treinos adiantados pelo atleta. A prescrição não muda: o payload guarda só a data
// original e a nova. Datas em AAAA-MM-DD. Sem banco, rede ou dependências.
import { planCount, releasedPhase } from "./plan-phase-release.ts";

export type PlanMove = { from: string; to: string; code: string; phase: number };

const DAYS = ["DOM", "SEG", "TER", "QUA", "QUI", "SEX", "SAB"] as const;
type Day = (typeof DAYS)[number];
type Weeks<S> = { days: Record<Day, S | null> }[];

/** Quantos dias à frente o atleta pode escolher um treino para adiantar. */
export const ADVANCE_WINDOW_DAYS = 7;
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

/** Treinos dos próximos dias e, para cada um, os dias livres antes dele. */
export function advanceable<S extends { code: string }>(
  weeks: Weeks<S>,
  start: string,
  moves: PlanMove[],
  today: string,
): Advanceable<S>[] {
  const monday = planMonday(start);
  const first = monday > today ? monday : today;
  const free: string[] = [];
  const out: Advanceable<S>[] = [];
  for (let date = first; date <= addDays(today, ADVANCE_WINDOW_DAYS); date = addDays(date, 1)) {
    const day = planDay(weeks, start, moves, date);
    if (day) out.push({ ...day, date, options: [...free] });
    else free.push(date);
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

/**
 * Nova lista de mudanças, ou null se não for permitido. `to` igual a `from` desfaz.
 * `date` é o dia em que o treino estava.
 */
export function moveWorkout<S extends { code: string }>(
  input: { weeks: Weeks<S>; start: string; moves: PlanMove[]; today: string; phase: number },
  from: string,
  to: string,
): { moves: PlanMove[]; date: string; code: string } | null {
  const { weeks, start, moves, today, phase } = input;
  const others = moves.filter((m) => m.from !== from && m.from >= addDays(today, -KEEP_DAYS));
  if (to === from) {
    const undone = undoableMoves(weeks, start, moves, today).find((m) => m.from === from);
    return undone ? { moves: others, date: undone.to, code: undone.code } : null;
  }
  const item = advanceable(weeks, start, moves, today).find((a) => a.from === from);
  if (!item?.options.includes(to)) return null;
  const { code } = item.session;
  return { moves: [...others, { from, to, code, phase }], date: item.date, code };
}
