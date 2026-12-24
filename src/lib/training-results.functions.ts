import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { assertCanManageStudentTraining } from "@/lib/company-permissions.server";
import type { CompletedRun } from "@/lib/garmin-activities";
import { isGarminEnabledFor } from "@/lib/garmin-feature";
import { isGarminSyncAllowed } from "@/lib/garmin-session.server";
import { createGarminStore } from "@/lib/garmin-store.server";
import { addDays, planMonday, planMoves, todayInBrazil } from "@/lib/plan-moves";
import { releasedPhase } from "@/lib/plan-phase-release";
import { getActivePlanSource, planPayloadToWeeks } from "@/lib/plan-to-weeks";
import type { DayCode } from "@/lib/planilha-5km-data";
import { planToCalendar, plannedOf, type CalendarWorkout } from "@/lib/training-calendar";
import { calendarDb as db, calendarPaces } from "@/lib/training-calendar.server";
import { TRAINING_PLAN_DISTANCES, type TrainingPlanDistance } from "@/lib/training-plan-access";
import { buildResults, resultsSince, type PlanInput } from "@/lib/training-results";
import { getOverridesFromPayload } from "@/lib/workout-overrides";

const fail = (message: string) => new Response(message, { status: 500 });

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
    weeks,
    start,
    end: plan.end_date,
    moves: planMoves(plan.payload, plan.plan_type),
    volume(from, session) {
      const monday = planMonday(start);
      const elapsed = (Date.parse(from) - Date.parse(monday)) / 86_400_000;
      const workout = volumes.get(
        `${addDays(monday, elapsed % (weeks.length * 7))}:${session.code}`,
      );
      if (workout) return plannedOf(workout, ftp);
      const { duration, distance } = session as {
        duration?: number | null;
        distance?: number | null;
      };
      return { minutes: duration ? duration / 60 : null, meters: distance ?? null };
    },
  };
}

/** Corridas do período, com as mesmas condições das outras telas. */
async function receivedRuns(athleteId: string | null, viewer: string, since: string) {
  if (!athleteId || !isGarminEnabledFor(athleteId, process.env.GARMIN_TEST_USER_IDS)) return null;
  const { data: canView, error } = await db.rpc("garmin_user_can_view", {
    _viewer: viewer,
    _athlete: athleteId,
    _purpose: "activities",
  });
  if (error) throw fail("Erro ao verificar a permissão.");
  if (
    canView !== true ||
    !(await isGarminSyncAllowed(createGarminStore(db), athleteId, "activities"))
  )
    return null;
  const [connection, activities] = await Promise.all([
    db.from("garmin_connections").select("connected_at").eq("user_id", athleteId).single(),
    db
      .from("garmin_activities")
      .select(
        "summary_id, local_date, duration_seconds, distance_meters, avg_heart_rate, is_manual",
      )
      .eq("user_id", athleteId)
      .gte("local_date", since)
      .order("started_at"),
  ]);
  if (connection.error || activities.error) throw fail("Erro ao carregar as corridas.");
  return {
    since: new Date(connection.data.connected_at).toLocaleDateString("en-CA", {
      timeZone: "America/Sao_Paulo",
    }),
    runs: activities.data.map(
      (r): CompletedRun => ({
        id: r.summary_id,
        date: r.local_date,
        durationSeconds: r.duration_seconds,
        distanceMeters: r.distance_meters === null ? null : Number(r.distance_meters),
        avgHeartRate: r.avg_heart_rate,
        manual: r.is_manual,
      }),
    ),
  };
}

/** Previsto e realizado das últimas semanas, para o atleta ou para quem cuida dele. */
export const getTrainingResults = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ studentId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const student = await assertCanManageStudentTraining(data.studentId, context.userId, true);
    const today = todayInBrazil();
    const since = resultsSince(today);
    const [plans, calendar, { ftp }, received] = await Promise.all([
      supabaseAdmin
        .from("training_plans")
        .select("plan_type, payload, start_date, end_date, created_at")
        .eq("student_id", student.id)
        .eq("status", "ativa")
        .order("updated_at", { ascending: false })
        .limit(1),
      db
        .from("calendar_workouts")
        .select("workout_date, advanced_from, workout, completed_at")
        .eq("student_id", student.id)
        .gte("workout_date", since)
        .lte("workout_date", addDays(planMonday(today), 6))
        .order("workout_date")
        .order("position"),
      calendarPaces(student),
      receivedRuns(student.user_id, context.userId, since),
    ]);
    if (plans.error || calendar.error) throw fail("Erro ao carregar os treinos.");
    const plan = plans.data[0];
    return {
      self: student.user_id === context.userId,
      // Quem cuida do atleta não fica sabendo qual das condições falta.
      receiving: received !== null,
      weeks: buildResults({
        today,
        plan: plan ? planInput(plan, ftp) : null,
        calendar: calendar.data.map((c) => {
          const workout = c.workout as unknown as CalendarWorkout;
          return {
            date: c.workout_date,
            name: workout.type,
            from: c.advanced_from,
            completed: c.completed_at !== null,
            ...plannedOf(workout, ftp),
          };
        }),
        runs: received?.runs ?? [],
        receivingSince: received?.since ?? null,
      }),
    };
  });
