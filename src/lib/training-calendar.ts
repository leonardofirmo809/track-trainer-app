// Calendário de treinos: formato do treino, datas, resumo semanal e a distribuição
// de uma planilha pelos dias. Sem banco nem rede. Datas em AAAA-MM-DD.
import { z } from "zod";
import { addDays, planMonday } from "./plan-moves.ts";
import { distributeWeek, type TypesMap } from "./planilha-5km-distribute.ts";
import { getStats } from "./planilha-5km-volumes.ts";
import {
  DAY_ORDER,
  PHASE_LABELS,
  WORKOUTS,
  WORKOUT_TYPES,
  type DayCode,
  type Workout,
  type ZoneId,
} from "./planilha-5km-data.ts";
import { PHASE_LABELS_10KM, WORKOUTS_10KM, WORKOUT_TYPES_10KM } from "./planilha-10km-data.ts";
import { PHASE_LABELS_21KM, WORKOUTS_21KM, WORKOUT_TYPES_21KM } from "./planilha-21km-data.ts";
import { PHASE_LABELS_42KM, WORKOUTS_42KM, WORKOUT_TYPES_42KM } from "./planilha-42km-data.ts";
import { computeWorkoutStat, paceSecForZone } from "./planilha-10km-stats.ts";
import { applyOverrides, getManualDayMap, type WorkoutOverrides } from "./workout-overrides.ts";
import type { TrainingPlanDistance } from "./training-plan-access.ts";

const zone = z.enum(["Z1", "Z2", "Z3", "Z4", "Z5"]);
const single = z.object({
  kind: z.literal("single"),
  value: z.number().positive().max(100_000),
  unit: z.enum(["min", "sec", "m"]),
  zone,
});
const item = z.discriminatedUnion("kind", [
  single,
  z.object({
    kind: z.literal("intervals"),
    reps: z.number().int().min(1).max(50),
    on: single,
    off: single,
  }),
  z.object({
    kind: z.literal("test"),
    meters: z.number().positive().max(100_000),
    label: z.string().max(120),
    note: z.string().max(300).optional(),
  }),
]);

export const calendarWorkoutSchema = z
  .object({
    code: z.string().trim().max(32),
    type: z.string().trim().min(1).max(60),
    zones: z.array(zone).max(5),
    sections: z
      .array(
        z.object({
          name: z.enum(["warmup", "main", "recovery", "complement"]),
          items: z.array(item).max(20),
        }),
      )
      .min(1)
      .max(8),
    note: z.string().trim().max(500).optional(),
    /** Totais da tabela da planilha de 5 km. Sem isto, são calculados das etapas. */
    planned: z.object({ minutes: z.number(), meters: z.number() }).optional(),
  })
  .refine((w) => w.sections.some((s) => s.items.length > 0), "O treino precisa de uma etapa.");
export type CalendarWorkout = z.infer<typeof calendarWorkoutSchema>;

export type CalendarEntry = {
  id: string;
  date: string;
  position: number;
  /** Dia do treinador, se o atleta adiantou. */
  advancedFrom: string | null;
  workout: CalendarWorkout;
  /** Marcado à mão como feito. */
  completed: boolean;
  /** Versão lida: a gravação é recusada se outra pessoa mudou o treino antes. */
  seen: string;
};
export type CalendarRun = {
  /** Modelo do relógio, para o crédito da Garmin. */
  device?: string | null;
  id: string;
  date: string;
  durationSeconds: number;
  distanceMeters: number | null;
};

// ── Datas ─────────────────────────────────────────────────────────────────────

export const mondayOf = planMonday;

/** Semanas (segundas-feiras) mostradas: uma só ou todas as que tocam o mês. */
export function visibleWeeks(date: string, view: "semana" | "mes"): string[] {
  if (view === "semana") return [mondayOf(date)];
  const month = date.slice(0, 7);
  const weeks: string[] = [];
  for (let d = mondayOf(`${month}-01`); d.slice(0, 7) <= month; d = addDays(d, 7)) weeks.push(d);
  return weeks;
}

export function shiftView(date: string, view: "semana" | "mes", step: 1 | -1): string {
  if (view === "semana") return addDays(date, 7 * step);
  const [year, month] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1 + step, 1)).toISOString().slice(0, 10);
}

export const weekDates = (monday: string) =>
  Array.from({ length: 7 }, (_, i) => addDays(monday, i));

export const sortEntries = <T extends { date: string; position: number }>(list: T[]) =>
  [...list].sort((a, b) => a.date.localeCompare(b.date) || a.position - b.position);

/** Aluno com treinador: só adianta, para hoje ou depois, treinos dos próximos 7 dias. */
export const athleteMayMove = (
  from: string,
  to: string,
  today: string,
  advancedFrom: string | null = null,
) =>
  to >= today &&
  ((to < from && from <= addDays(today, 7)) ||
    // Desfazer um adiantamento: no máximo até o dia que o treinador marcou.
    (advancedFrom !== null && to !== from && to <= advancedFrom));

// ── Totais ────────────────────────────────────────────────────────────────────

/** Sem avaliação, o ritmo é só uma referência para desenhar o gráfico. */
const FALLBACK_PACE = 330;

/** Minutos e metros previstos; nulo quando falta a avaliação para estimar. */
export function plannedOf(workout: CalendarWorkout, ftp: number) {
  if (workout.planned) return workout.planned;
  const all = workout.sections.flatMap((s) => s.items);
  const units = all.flatMap((i) =>
    i.kind === "intervals" ? [i.on.unit, i.off.unit] : i.kind === "single" ? [i.unit] : ["m"],
  );
  const stat = computeWorkoutStat(workout as never, ftp || FALLBACK_PACE);
  return {
    minutes: ftp || !units.includes("m") ? stat.durationMin : null,
    meters: ftp || units.every((u) => u === "m") ? stat.volumeM : null,
  };
}

export type Segment = { zone: ZoneId; seconds: number };

/** Etapas na ordem em que são corridas, para o gráfico do card. */
export function segmentsOf(workout: CalendarWorkout, ftp: number): Segment[] {
  const of = (s: z.infer<typeof single>): Segment => ({
    zone: s.zone,
    seconds:
      s.unit === "min"
        ? s.value * 60
        : s.unit === "sec"
          ? s.value
          : (s.value / 1000) * paceSecForZone(ftp || FALLBACK_PACE, s.zone),
  });
  return workout.sections
    .flatMap((s) => s.items)
    .flatMap((i) =>
      i.kind === "single"
        ? [of(i)]
        : i.kind === "test"
          ? [of({ kind: "single", value: i.meters, unit: "m", zone: "Z3" })]
          : Array.from({ length: i.reps }, () => [of(i.on), of(i.off)]).flat(),
    );
}

/** Mesma divisão 80/20 da planilha: Z1 e Z2 leve; o resto, forte. */
export function intensityOf(workout: CalendarWorkout, ftp: number): "low" | "moderate" | "high" {
  const segments = segmentsOf(workout, ftp);
  const total = segments.reduce((a, s) => a + s.seconds, 0);
  const sum = (zones: ZoneId[]) =>
    segments.filter((s) => zones.includes(s.zone)).reduce((a, s) => a + s.seconds, 0) / total;
  if (sum(["Z4", "Z5"]) >= 0.1) return "high";
  return sum(["Z3", "Z4", "Z5"]) > 0 ? "moderate" : "low";
}

/** Feitos: marcados à mão ou com corrida no mesmo dia, na ordem do dia. */
export function doneIds(entries: CalendarEntry[], runs: CalendarRun[]): Set<string> {
  const left = new Map<string, number>();
  for (const r of runs) left.set(r.date, (left.get(r.date) ?? 0) + 1);
  const done = new Set<string>();
  for (const e of sortEntries(entries)) {
    const n = left.get(e.date) ?? 0;
    if (n > 0) left.set(e.date, n - 1);
    if (n > 0 || e.completed) done.add(e.id);
  }
  return done;
}

export type WeekTotals = {
  planned: number;
  done: number;
  plannedMeters: number;
  doneMeters: number;
  plannedMinutes: number;
  doneMinutes: number;
  /** % dos treinos até hoje que foram feitos; nulo antes do primeiro. */
  adherence: number | null;
  /** Algum total ficou de fora por falta de avaliação. */
  incomplete: boolean;
};

/**
 * O treino de hoje só entra na adesão depois de feito. Treino marcado à mão, sem
 * corrida recebida, conta pelo previsto.
 */
export function weekTotals(
  monday: string,
  entries: CalendarEntry[],
  runs: CalendarRun[],
  today: string,
  ftp: number,
): WeekTotals {
  const last = addDays(monday, 6);
  const inWeek = (d: { date: string }) => d.date >= monday && d.date <= last;
  const week = sortEntries(entries.filter(inWeek));
  const weekRuns = runs.filter(inWeek);
  const done = doneIds(week, weekRuns);
  const totals: WeekTotals = {
    planned: week.length,
    done: done.size,
    plannedMeters: 0,
    doneMeters: weekRuns.reduce((a, r) => a + (r.distanceMeters ?? 0), 0),
    plannedMinutes: 0,
    doneMinutes: weekRuns.reduce((a, r) => a + r.durationSeconds / 60, 0),
    adherence: null,
    incomplete: false,
  };
  const used = new Map<string, number>();
  let due = 0;
  let dueDone = 0;
  for (const e of week) {
    const { minutes, meters } = plannedOf(e.workout, ftp);
    if (minutes === null || meters === null) totals.incomplete = true;
    totals.plannedMinutes += minutes ?? 0;
    totals.plannedMeters += meters ?? 0;
    const nth = used.get(e.date) ?? 0;
    used.set(e.date, nth + 1);
    const fromRun = nth < weekRuns.filter((r) => r.date === e.date).length;
    if (done.has(e.id) && !fromRun) {
      totals.doneMinutes += minutes ?? 0;
      totals.doneMeters += meters ?? 0;
    }
    if (e.date < today || done.has(e.id)) {
      due++;
      if (done.has(e.id)) dueDone++;
    }
  }
  if (due > 0) totals.adherence = Math.round((dueDone / due) * 100);
  return totals;
}

// ── Planilha → dias ───────────────────────────────────────────────────────────

type Catalog = Record<1 | 2, Record<number, Workout[][]>>;
const CATALOG: Record<
  TrainingPlanDistance,
  {
    workouts: Catalog;
    types: TypesMap;
    phases: Record<number, { title: string; subtitle: string }>;
  }
> = {
  "5km": { workouts: WORKOUTS as unknown as Catalog, types: WORKOUT_TYPES, phases: PHASE_LABELS },
  "10km": {
    workouts: WORKOUTS_10KM as unknown as Catalog,
    types: WORKOUT_TYPES_10KM,
    phases: PHASE_LABELS_10KM,
  },
  "21km": {
    workouts: WORKOUTS_21KM as unknown as Catalog,
    types: WORKOUT_TYPES_21KM,
    phases: PHASE_LABELS_21KM,
  },
  "42km": {
    workouts: WORKOUTS_42KM as unknown as Catalog,
    types: WORKOUT_TYPES_42KM,
    phases: PHASE_LABELS_42KM,
  },
};

export const phasesOf = (planType: TrainingPlanDistance) =>
  Object.entries(CATALOG[planType].phases).map(([n, p]) => ({ phase: Number(n), ...p }));

export const WORKOUT_TYPE_NAMES = [
  ...new Set(Object.values(CATALOG).flatMap((c) => Object.keys(c.types))),
];

export type PlanDayPreview = {
  date: string;
  week: number;
  source: string;
  workout: CalendarWorkout;
};

/**
 * Os treinos de um plano (4 semanas) nas suas datas. A semana 1 é a da data de
 * início; o que cairia antes dela fica de fora e é contado em `before`.
 */
export function planToCalendar(input: {
  planType: TrainingPlanDistance;
  level: 1 | 2;
  phase: number;
  weekDays: DayCode[];
  start: string;
  overrides: WorkoutOverrides;
}): { days: PlanDayPreview[]; before: number; withoutDay: string[] } {
  const { planType, level, phase, weekDays, start, overrides } = input;
  const { workouts, types } = CATALOG[planType];
  const monday = mondayOf(start);
  const days: PlanDayPreview[] = [];
  const withoutDay: string[] = [];
  let before = 0;
  (workouts[level][phase] ?? []).forEach((catalogWeek, w) => {
    const patch = overrides[String(phase)]?.[String(w)];
    const list = applyOverrides(catalogWeek, patch);
    const week = distributeWeek(list, weekDays, level, types, {
      manualDayByCode: getManualDayMap(patch, list),
      noDrop: true,
    });
    withoutDay.push(...week.unassigned.map((x) => `${x.code} ${x.type}`));
    const codes = new Map<string, number>();
    for (const { day, workout } of week.assignments) {
      if (!workout) continue;
      const nth = (codes.get(workout.code) ?? 0) + 1;
      codes.set(workout.code, nth);
      const date = addDays(monday, w * 7 + DAY_ORDER.indexOf(day));
      if (date < start) {
        before++;
        continue;
      }
      const { code, type, zones, sections, note } = workout;
      // A planilha de 5 km tem totais próprios; valem enquanto o treino é o original.
      const stat =
        planType === "5km" && catalogWeek.includes(workout)
          ? getStats(level, phase as 1, w, code)
          : null;
      days.push({
        date,
        week: w + 1,
        source: [planType, level, phase, monday, w + 1, code + (nth > 1 ? `#${nth}` : "")].join(
          ":",
        ),
        workout: calendarWorkoutSchema.parse({
          code,
          type,
          zones,
          sections,
          ...(note ? { note } : {}),
          ...(stat ? { planned: { minutes: stat.durationMin, meters: stat.volumeM } } : {}),
        }),
      });
    }
  });
  return { days, before, withoutDay };
}
