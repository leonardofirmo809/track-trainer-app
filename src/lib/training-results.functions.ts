import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { assertCanManageStudentTraining } from "@/lib/company-permissions.server";
import type { CompletedRun, RunExtras } from "@/lib/garmin-activities";
import { isGarminEnabledFor } from "@/lib/garmin-feature";
import { timeInZones, type PaceZone, type RunDetails } from "@/lib/garmin-run-details";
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

/** As mesmas condições das outras telas: quem vê, conexão, permissão e aceite. */
async function maySee(
  athleteId: string | null,
  viewer: string,
  purpose: "activities" | "activity_details",
): Promise<boolean> {
  if (!athleteId || !isGarminEnabledFor(athleteId, process.env.GARMIN_TEST_USER_IDS)) return false;
  const { data, error } = await db.rpc("garmin_user_can_view", {
    _viewer: viewer,
    _athlete: athleteId,
    _purpose: purpose,
  });
  if (error) throw fail("Erro ao verificar a permissão.");
  return data === true && isGarminSyncAllowed(createGarminStore(db), athleteId, purpose);
}

/** Corridas do período; nulo se não chegam ou se quem vê não pode. */
async function receivedRuns(athleteId: string | null, viewer: string, since: string) {
  if (!athleteId || !(await maySee(athleteId, viewer, "activities"))) return null;
  // O texto aceito para a assessoria só cita horário e tipo nos detalhes.
  const full = athleteId === viewer || (await maySee(athleteId, viewer, "activity_details"));
  const [connection, activities] = await Promise.all([
    db.from("garmin_connections").select("connected_at").eq("user_id", athleteId).single(),
    db
      .from("garmin_activities")
      .select(
        "summary_id, activity_type, started_at, local_date, duration_seconds, distance_meters, avg_heart_rate, is_manual, device_name",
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
        ...(full ? { startedAt: r.started_at, type: r.activity_type, device: r.device_name } : {}),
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

/** Detalhes de uma corrida. Sem o aceite do atleta, nada além do que a lista já mostra. */
export const getRunDetails = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ studentId: z.string().uuid(), runId: z.string().min(1).max(200) }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const student = await assertCanManageStudentTraining(data.studentId, context.userId, true);
    const self = student.user_id === context.userId;
    if (!(await maySee(student.user_id, context.userId, "activity_details")))
      return { state: "not_allowed" as const, self };
    const { data: run, error } = await db
      .from("garmin_activities")
      .select(
        "started_at, max_heart_rate, max_speed, avg_cadence, max_cadence, elevation_gain, elevation_loss, calories, steps",
      )
      .eq("user_id", student.user_id)
      .eq("summary_id", data.runId)
      .maybeSingle();
    if (error) throw fail("Erro ao carregar a corrida.");
    if (!run) throw new Response("Corrida não encontrada.", { status: 404 });
    const [saved, { zones }] = await Promise.all([
      db
        .from("garmin_run_details")
        .select("details")
        .eq("user_id", student.user_id)
        .eq("started_at", run.started_at)
        .maybeSingle(),
      calendarPaces(student),
    ]);
    if (saved.error) throw fail("Erro ao carregar os detalhes.");
    const details = (saved.data?.details ?? null) as RunDetails | null;
    const number = (v: unknown) => (v === null ? null : Number(v));
    const extras: Omit<RunExtras, "device"> = {
      maxHeartRate: run.max_heart_rate,
      maxSpeed: number(run.max_speed),
      avgCadence: number(run.avg_cadence),
      maxCadence: number(run.max_cadence),
      elevationGain: number(run.elevation_gain),
      elevationLoss: number(run.elevation_loss),
      calories: run.calories,
      steps: run.steps,
    };
    return {
      state: "ready" as const,
      extras,
      details,
      zones: details && zones ? timeInZones(details, zones as PaceZone[]) : [],
    };
  });
