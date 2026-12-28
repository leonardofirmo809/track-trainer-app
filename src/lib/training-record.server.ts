// O registro de treino de um atleta num período: o previsto (calendário ou planilha),
// as corridas recebidas e o vínculo entre eles. Fonte única do calendário e de Resultados.
import { planKeyOfSource } from "@/lib/garmin-workout";
import { addDays, planMonday, planMoves, todayInBrazil } from "@/lib/plan-moves";
import { releasedPhase } from "@/lib/plan-phase-release";
import { getActivePlanSource, planPayloadToWeeks } from "@/lib/plan-to-weeks";
import type { DayCode } from "@/lib/planilha-5km-data";
import { receivedRuns, saveAutomaticLink } from "@/lib/received-runs.server";
import {
  planToCalendar,
  plannedOf,
  type CalendarEntry,
  type CalendarWorkout,
} from "@/lib/training-calendar";
import {
  calendarDb as db,
  calendarPaces,
  type CalendarStudent,
} from "@/lib/training-calendar.server";
import {
  DEFAULT_CRITERIA,
  matchRuns,
  measureOf,
  type Criteria,
  type Prescribed,
} from "@/lib/training-match";
import { TRAINING_PLAN_DISTANCES, type TrainingPlanDistance } from "@/lib/training-plan-access";
import { prescribed, type PlanInput } from "@/lib/training-results";
import { getOverridesFromPayload } from "@/lib/workout-overrides";

const fail = (message: string) => new Response(message, { status: 500 });
/** Margem para achar o treino de uma corrida de outro dia. */
const MARGIN_DAYS = 14;

type PlanRow = {
  plan_type: string;
  payload: unknown;
  start_date: string | null;
  end_date: string | null;
  created_at: string;
};

function planInput(plan: PlanRow, ftp: number): PlanInput {
  const start = plan.start_date ?? plan.created_at;
  const weeks = planPayloadToWeeks(plan.payload, 4, plan.plan_type);
  // Minutos e km iguais aos da planilha. No editor avançado, os que o treinador digitou.
  const volumes = new Map<string, CalendarWorkout>();
  const p = (plan.payload ?? {}) as { level?: number; weekDays?: DayCode[] };
  if (
    getActivePlanSource(plan.payload) !== "advanced" &&
    (TRAINING_PLAN_DISTANCES as readonly string[]).includes(plan.plan_type) &&
    (p.level === 1 || p.level === 2) &&
    Array.isArray(p.weekDays)
  )
    for (const d of planToCalendar({
      planType: plan.plan_type as TrainingPlanDistance,
      level: p.level,
      phase: releasedPhase(plan.payload, plan.plan_type),
      weekDays: p.weekDays,
      start: planMonday(start),
      overrides: getOverridesFromPayload(plan.payload),
    }).days)
      volumes.set(`${d.date}:${d.workout.code}`, d.workout);
  return {
    type: plan.plan_type,
    weeks,
    start,
    end: plan.end_date,
    moves: planMoves(plan.payload, plan.plan_type),
    detail(from, session) {
      const monday = planMonday(start);
      const elapsed = (Date.parse(from) - Date.parse(monday)) / 86_400_000;
      const workout = volumes.get(
        `${addDays(monday, elapsed % (weeks.length * 7))}:${session.code}`,
      );
      if (workout) return { ...plannedOf(workout, ftp), measure: measureOf(workout), workout };
      const { duration, distance } = session as {
        duration?: number | null;
        distance?: number | null;
      };
      return {
        minutes: duration ? duration / 60 : null,
        meters: distance ?? null,
        measure: duration ? "time" : "distance",
      };
    },
  };
}

/** Critérios da assessoria do atleta, ou os padrões. */
export async function loadCriteria(companyId: string | null): Promise<Criteria> {
  if (!companyId) return DEFAULT_CRITERIA;
  const { data, error } = await db
    .from("company_training_criteria")
    .select("done_percent, match_min, match_max, pace_tolerance")
    .eq("company_id", companyId)
    .maybeSingle();
  if (error) throw fail("Erro ao carregar os critérios dos treinos.");
  return data
    ? {
        donePercent: data.done_percent,
        matchMin: data.match_min,
        matchMax: data.match_max,
        paceTolerance: data.pace_tolerance,
      }
    : DEFAULT_CRITERIA;
}

export const calendarRef = (id: string) => `cal:${id}`;

type Row = {
  id: string;
  workout_date: string;
  position: number;
  advanced_from: string | null;
  workout: CalendarWorkout;
  source: string | null;
  completed_at: string | null;
  updated_at: string;
};

/**
 * Traz um pouco além do período pedido: um treino e a corrida dele podem estar em dias
 * diferentes. Quem usa filtra pelas datas que mostra.
 */
export async function loadTraining(
  student: CalendarStudent,
  viewer: string,
  period: { from: string; to: string },
) {
  const today = todayInBrazil();
  // Semanas inteiras: a escolha entre calendário e planilha é por semana.
  const from = planMonday(addDays(period.from, -MARGIN_DAYS));
  const to = addDays(planMonday(addDays(period.to, MARGIN_DAYS)), 6);
  const [plans, calendar, { zones, ftp }, received, criteria] = await Promise.all([
    db
      .from("training_plans")
      .select("plan_type, payload, start_date, end_date, created_at")
      .eq("student_id", student.id)
      .eq("status", "ativa")
      .order("updated_at", { ascending: false })
      .limit(1),
    db
      .from("calendar_workouts")
      .select(
        "id, workout_date, position, advanced_from, workout, source, completed_at, updated_at",
      )
      .eq("student_id", student.id)
      .gte("workout_date", from)
      .lte("workout_date", to)
      .order("workout_date")
      .order("position")
      .order("created_at"),
    calendarPaces(student),
    receivedRuns(student.user_id, viewer, from, to),
    loadCriteria(student.company_id),
  ]);
  if (plans.error || calendar.error) throw fail("Erro ao carregar os treinos.");
  const rows = new Map((calendar.data as Row[]).map((r) => [calendarRef(r.id), r]));
  const plan = plans.data[0] as PlanRow | undefined;
  const { items, runs, created } = matchRuns(
    prescribed({
      today,
      from,
      to,
      plan: plan ? planInput(plan, ftp) : null,
      calendar: [...rows].map(([ref, r]) => ({
        ref,
        planKey: planKeyOfSource(r.source),
        date: r.workout_date,
        from: r.advanced_from,
        name: r.workout.type,
        completed: r.completed_at !== null,
        source: "calendar",
        measure: measureOf(r.workout),
        workout: r.workout,
        ...plannedOf(r.workout, ftp),
      })),
    }),
    received?.runs ?? [],
    received?.links ?? [],
    criteria,
  );
  // Grava o vínculo sem dúvida: mover o treino depois não o desfaz.
  await Promise.all(
    created.map(({ runId, item }) =>
      saveAutomaticLink({ athleteId: student.user_id!, runId, item }).catch(() =>
        console.error("[Treinos] vínculo automático não gravado."),
      ),
    ),
  );
  const entries = items.map((i): CalendarEntry => {
    const row = rows.get(i.ref);
    return {
      id: row?.id ?? i.ref,
      ref: i.ref,
      date: i.date,
      position: row?.position ?? 0,
      advancedFrom: i.from,
      // Planilha do editor avançado ou de um ciclo anterior: só o nome e os totais.
      workout: i.workout ?? { code: "", type: i.name, zones: [], sections: [] },
      completed: i.completed,
      seen: row?.updated_at ?? "",
      source: i.source,
      minutes: i.minutes,
      meters: i.meters,
      measure: i.measure,
    };
  });
  return {
    today,
    items,
    entries,
    runs,
    zones,
    ftp,
    criteria,
    receivingSince: received?.since ?? null,
  };
}
