import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { isCompanyAccessActive } from "@/lib/company-access";
import { assertCanCreateTrainingPlan } from "@/lib/company-permissions.server";
import { isGarminEnabledFor } from "@/lib/garmin-feature";
import { isGarminSyncAllowed } from "@/lib/garmin-session.server";
import { createGarminStore } from "@/lib/garmin-store.server";
import { todayInBrazil } from "@/lib/plan-moves";
import { planCount, releasedPhase } from "@/lib/plan-phase-release";
import { getActivePlanSource } from "@/lib/plan-to-weeks";
import {
  athleteMayMove,
  calendarWorkoutSchema,
  planToCalendar,
  type CalendarEntry,
  type CalendarRun,
  type CalendarWorkout,
} from "@/lib/training-calendar";
import {
  calendarAccess,
  calendarDb as db,
  calendarPaces,
  canSyncGarmin,
  garminStatuses,
  maySeeDevice,
  removeFromGarmin,
  sendToGarmin,
  syncMovedWorkout,
  type CalendarStudent,
} from "@/lib/training-calendar.server";
import { TRAINING_PLAN_DISTANCES, type TrainingPlanDistance } from "@/lib/training-plan-access";
import { getOverridesFromPayload } from "@/lib/workout-overrides";

const date = z.string().date();
const studentId = z.string().uuid();
const target = z.object({ studentId, id: z.string().uuid(), seen: z.string().min(1).max(40) });

const CHANGED = "Este treino mudou enquanto isso. O calendário foi atualizado; tente de novo.";
const fail = (message: string, status: number) => new Response(message, { status });

type Row = {
  id: string;
  workout_date: string;
  position: number;
  advanced_from: string | null;
  workout: CalendarWorkout;
  completed_at: string | null;
  updated_at: string;
};
const COLUMNS = "id, workout_date, position, advanced_from, workout, completed_at, updated_at";
const toEntry = (r: Row): CalendarEntry => ({
  id: r.id,
  date: r.workout_date,
  position: r.position,
  workout: r.workout,
  advancedFrom: r.advanced_from,
  completed: r.completed_at !== null,
  seen: r.updated_at,
});

async function assertFull(id: string, userId: string) {
  const access = await calendarAccess(id, userId);
  if (access.mode !== "full")
    throw fail("Só o seu treinador pode mudar os treinos. Você pode adiantar um treino.", 403);
  return access;
}

async function getEntry(student: string, id: string): Promise<CalendarEntry> {
  const { data, error } = await db
    .from("calendar_workouts")
    .select(COLUMNS)
    .eq("student_id", student)
    .eq("id", id)
    .maybeSingle();
  if (error) throw fail("Erro ao carregar o treino.", 500);
  if (!data) throw fail("Este treino não existe mais.", 404);
  return toEntry(data as Row);
}

async function getRuns(student: CalendarStudent, viewer: string, from: string, to: string) {
  const athleteId = student.user_id;
  if (!athleteId || !isGarminEnabledFor(athleteId, process.env.GARMIN_TEST_USER_IDS)) return [];
  const { data: canView, error } = await db.rpc("garmin_user_can_view", {
    _viewer: viewer,
    _athlete: athleteId,
    _purpose: "activities",
  });
  if (error) throw fail("Erro ao verificar a permissão.", 500);
  if (
    canView !== true ||
    !(await isGarminSyncAllowed(createGarminStore(db), athleteId, "activities"))
  )
    return [];
  const device = await maySeeDevice(viewer, athleteId);
  const { data, error: runsError } = await db
    .from("garmin_activities")
    .select("summary_id, local_date, duration_seconds, distance_meters, device_name")
    .eq("user_id", athleteId)
    .gte("local_date", from)
    .lte("local_date", to)
    .order("started_at");
  if (runsError) throw fail("Erro ao carregar as corridas.", 500);
  return data.map(
    (r): CalendarRun => ({
      id: r.summary_id,
      date: r.local_date,
      durationSeconds: r.duration_seconds,
      distanceMeters: r.distance_meters === null ? null : Number(r.distance_meters),
      device: device ? r.device_name : null,
    }),
  );
}

export const getTrainingCalendar = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({ studentId, from: date, to: date })
      .refine((v) => (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000 <= 45, "Período longo.")
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { student, self, mode } = await calendarAccess(data.studentId, context.userId);
    const [{ data: rows, error }, { zones, ftp }, runs, canSend] = await Promise.all([
      db
        .from("calendar_workouts")
        .select(COLUMNS)
        .eq("student_id", student.id)
        .gte("workout_date", data.from)
        .lte("workout_date", data.to)
        .order("workout_date")
        .order("position")
        .order("created_at"),
      calendarPaces(student),
      getRuns(student, context.userId, data.from, data.to),
      canSyncGarmin(student, context.userId),
    ]);
    if (error) throw fail("Erro ao carregar o calendário.", 500);
    const entries = (rows as Row[]).map(toEntry);
    return {
      entries,
      runs,
      zones,
      ftp,
      self,
      mode,
      // null = sem envio à Garmin para este atleta ou para quem está vendo.
      garmin:
        canSend && student.user_id ? await garminStatuses(student.user_id, entries, zones) : null,
    };
  });

export const saveCalendarWorkout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        studentId,
        workout: calendarWorkoutSchema,
        // Treino novo (data) ou edição (id + versão lida).
        to: z.union([z.object({ date }), target.pick({ id: true, seen: true })]),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { student } = await assertFull(data.studentId, context.userId);
    if ("date" in data.to) {
      const { error } = await db.from("calendar_workouts").insert({
        student_id: student.id,
        workout_date: data.to.date,
        workout: data.workout,
        created_by: context.userId,
      });
      if (error) throw fail("Não foi possível criar o treino.", 500);
      return { ok: true as const };
    }
    const { data: updated, error } = await db
      .from("calendar_workouts")
      .update({ workout: data.workout, updated_at: new Date().toISOString() })
      .eq("student_id", student.id)
      .eq("id", data.to.id)
      .eq("updated_at", data.to.seen)
      .select("id");
    if (error) throw fail("Não foi possível salvar o treino.", 500);
    if (!updated.length) throw fail(CHANGED, 409);
    return { ok: true as const };
  });

export const moveCalendarWorkout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    // `order`: os treinos do dia de destino, já com este no lugar.
    target.extend({ date, order: z.array(z.string().uuid()).max(30) }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { student, mode } = await calendarAccess(data.studentId, context.userId);
    const entry = await getEntry(student.id, data.id);
    if (
      mode !== "full" &&
      !athleteMayMove(entry.date, data.date, todayInBrazil(), entry.advancedFrom)
    )
      throw fail("Você só pode adiantar treinos dos próximos 7 dias. Fale com seu treinador.", 403);
    const { data: seen, error } = await db.rpc("calendar_move_workout", {
      _student: student.id,
      _id: data.id,
      _seen: data.seen,
      _date: data.date,
      _order: data.order,
      _athlete: mode !== "full",
    });
    if (error) throw fail("Não foi possível mover o treino.", 500);
    if (!seen) throw fail(CHANGED, 409);
    const garmin =
      entry.date === data.date
        ? ("none" as const)
        : await syncMovedWorkout(student, context.userId, { ...entry, date: data.date });
    return { seen: seen as string, garmin };
  });

export const copyCalendarWorkout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ studentId, id: z.string().uuid(), date }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { student } = await assertFull(data.studentId, context.userId);
    const entry = await getEntry(student.id, data.id);
    const { error } = await db.from("calendar_workouts").insert({
      student_id: student.id,
      workout_date: data.date,
      workout: entry.workout,
      created_by: context.userId,
    });
    if (error) throw fail("Não foi possível copiar o treino.", 500);
    return { ok: true as const };
  });

export const deleteCalendarWorkout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => target.parse(input))
  .handler(async ({ data, context }) => {
    const { student } = await assertFull(data.studentId, context.userId);
    const entry = await getEntry(student.id, data.id);
    if (entry.seen !== data.seen) throw fail(CHANGED, 409);
    const clean = await removeFromGarmin(student, context.userId, data.id, todayInBrazil());
    const { error } = await db
      .from("calendar_workouts")
      .delete()
      .eq("student_id", student.id)
      .eq("id", data.id);
    if (error) throw fail("Não foi possível excluir o treino.", 500);
    return { leftOnGarmin: !clean };
  });

export const completeCalendarWorkout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => target.extend({ done: z.boolean() }).parse(input))
  .handler(async ({ data, context }) => {
    const { student } = await calendarAccess(data.studentId, context.userId);
    const entry = await getEntry(student.id, data.id);
    if (data.done && entry.date > todayInBrazil())
      throw fail("Este treino ainda não chegou. Adiante-o para hoje antes de marcar.", 409);
    const now = new Date().toISOString();
    const { data: updated, error } = await db
      .from("calendar_workouts")
      .update({ completed_at: data.done ? now : null, updated_at: now })
      .eq("student_id", student.id)
      .eq("id", data.id)
      .eq("updated_at", data.seen)
      .select("id");
    if (error) throw fail("Não foi possível marcar o treino.", 500);
    if (!updated.length) throw fail(CHANGED, 409);
    return { ok: true as const };
  });

export const sendCalendarWorkout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ studentId, id: z.string().uuid(), force: z.boolean() }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { student } = await calendarAccess(data.studentId, context.userId);
    const entry = await getEntry(student.id, data.id);
    if (entry.date < todayInBrazil()) throw fail("Este treino já passou.", 400);
    await sendToGarmin(student, context.userId, entry, data.force);
    return { ok: true as const };
  });

// ── Aplicar planilha ──────────────────────────────────────────────────────────

const planSchema = z.object({
  studentId,
  planType: z.enum(TRAINING_PLAN_DISTANCES),
  level: z.union([z.literal(1), z.literal(2)]),
  phase: z.number().int().min(1).max(5),
  weekDays: z
    .array(z.enum(["SEG", "TER", "QUA", "QUI", "SEX", "SAB", "DOM"]))
    .min(2)
    .max(7)
    .refine((d) => new Set(d).size === d.length),
  start: date,
});

async function activePlan(id: string, planType: TrainingPlanDistance) {
  const { data, error } = await db
    .from("training_plans")
    .select("payload")
    .eq("student_id", id)
    .eq("plan_type", planType)
    .eq("status", "ativa")
    .order("updated_at", { ascending: false })
    .limit(1);
  if (error) throw fail("Erro ao carregar a planilha.", 500);
  return (data[0] as { payload: unknown } | undefined) ?? null;
}

/** O que o aluno já usa em cada planilha, para preencher a tela. Só leitura. */
export const getCalendarPlanDefaults = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ studentId }).parse(input))
  .handler(async ({ data, context }) => {
    const { student, staff } = await assertFull(data.studentId, context.userId);
    const { data: rows, error } = await db
      .from("training_plans")
      .select("plan_type, payload")
      .eq("student_id", student.id)
      .eq("status", "ativa")
      .order("updated_at", { ascending: false });
    if (error) throw fail("Erro ao carregar as planilhas.", 500);
    return {
      // O corredor sem treinador recebe um plano por vez.
      onlyReleased: !staff,
      plans: (rows as { plan_type: string; payload: Record<string, unknown> }[])
        .filter((r) => (TRAINING_PLAN_DISTANCES as readonly string[]).includes(r.plan_type))
        .map((r) => ({
          planType: r.plan_type as TrainingPlanDistance,
          level: (r.payload?.level === 2 ? 2 : 1) as 1 | 2,
          weekDays: (Array.isArray(r.payload?.weekDays) ? r.payload.weekDays : []) as string[],
          phase: releasedPhase(r.payload, r.plan_type),
          source: getActivePlanSource(r.payload),
        })),
    };
  });

async function preparePlan(data: z.infer<typeof planSchema>, userId: string) {
  const { student, staff } = await assertFull(data.studentId, userId);
  if (data.phase > planCount(data.planType)) throw fail("Este plano não existe.", 400);
  const plan = await activePlan(student.id, data.planType);
  if (!staff && (!plan || data.phase > releasedPhase(plan.payload, data.planType)))
    throw fail("Este plano ainda não foi liberado para você.", 403);
  // Mesma regra comercial de criar uma planilha nova.
  if (!plan) await assertCanCreateTrainingPlan(student.id, userId, data.planType);
  const result = planToCalendar({ ...data, overrides: getOverridesFromPayload(plan?.payload) });
  if (result.days.length === 0) throw fail("Nenhum treino para aplicar com essas opções.", 400);
  return { student, ...result, adjusted: getActivePlanSource(plan?.payload) };
}

export const previewCalendarPlan = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => planSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { student, days, before, withoutDay, adjusted } = await preparePlan(data, context.userId);
    const { data: rows, error } = await db
      .from("calendar_workouts")
      .select("workout_date, source")
      .eq("student_id", student.id);
    if (error) throw fail("Erro ao conferir o calendário.", 500);
    const existing = rows as { workout_date: string; source: string | null }[];
    const sources = new Set(existing.map((r) => r.source));
    const dates = new Set(existing.map((r) => r.workout_date));
    return {
      days: days.map((d) => ({
        ...d,
        already: sources.has(d.source),
        busy: !sources.has(d.source) && dates.has(d.date),
      })),
      before,
      withoutDay,
      adjusted,
    };
  });

export const applyCalendarPlan = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => planSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { student, days } = await preparePlan(data, context.userId);
    // Um comando só: entra tudo ou nada. Os que já foram aplicados são pulados.
    const { data: added, error } = await db
      .from("calendar_workouts")
      .upsert(
        days.map((d) => ({
          student_id: student.id,
          workout_date: d.date,
          position: 50,
          workout: d.workout,
          source: d.source,
          created_by: context.userId,
        })),
        { onConflict: "student_id,source", ignoreDuplicates: true },
      )
      .select("id");
    if (error) throw fail("Não foi possível aplicar a planilha.", 500);
    return { added: added.length, skipped: days.length - added.length };
  });

// ── Biblioteca ────────────────────────────────────────────────────────────────

/** Assessoria ativa de quem está usando; null = biblioteca só da pessoa. */
async function libraryCompany(userId: string): Promise<string | null> {
  const { data, error } = await db
    .from("company_members")
    .select("company_id")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw fail("Erro ao carregar a biblioteca.", 500);
  const companyId = (data as { company_id: string } | null)?.company_id;
  if (!companyId) return null;
  const { data: company, error: companyError } = await db
    .from("companies")
    .select("status, expires_at")
    .eq("id", companyId)
    .single();
  if (companyError) throw fail("Erro ao carregar a biblioteca.", 500);
  return isCompanyAccessActive({ status: company.status, expiresAt: company.expires_at })
    ? companyId
    : null;
}

const mine = (companyId: string | null, userId: string) =>
  companyId
    ? `company_id.eq.${companyId},and(company_id.is.null,created_by.eq.${userId})`
    : `and(company_id.is.null,created_by.eq.${userId})`;

export const listCalendarLibrary = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await db
      .from("calendar_library")
      .select("id, name, workout, created_by")
      .or(mine(await libraryCompany(context.userId), context.userId))
      .order("name")
      .limit(500);
    if (error) throw fail("Erro ao carregar a biblioteca.", 500);
    return (
      data as { id: string; name: string; workout: CalendarWorkout; created_by: string }[]
    ).map(({ created_by, ...i }) => ({ ...i, mine: created_by === context.userId }));
  });

export const saveToCalendarLibrary = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({ studentId, id: z.string().uuid(), name: z.string().trim().min(1).max(80) })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { student } = await assertFull(data.studentId, context.userId);
    const entry = await getEntry(student.id, data.id);
    const { error } = await db.from("calendar_library").insert({
      company_id: await libraryCompany(context.userId),
      created_by: context.userId,
      name: data.name,
      workout: entry.workout,
    });
    if (error) throw fail("Não foi possível salvar na biblioteca.", 500);
    return { ok: true as const };
  });

export const deleteFromCalendarLibrary = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { error } = await db
      .from("calendar_library")
      .delete()
      .eq("id", data.id)
      .eq("created_by", context.userId);
    if (error) throw fail("Não foi possível excluir da biblioteca.", 500);
    return { ok: true as const };
  });
