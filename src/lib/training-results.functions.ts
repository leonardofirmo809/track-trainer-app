import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { assertCanManageStudentTraining } from "@/lib/company-permissions.server";
import type { RunExtras } from "@/lib/garmin-activities";
import { timeInZones, type PaceZone, type RunDetails } from "@/lib/garmin-run-details";
import { addDays, planMonday, todayInBrazil } from "@/lib/plan-moves";
import { calendarAccess, calendarDb as db, calendarPaces } from "@/lib/training-calendar.server";
import { comparePace, plannedZones } from "@/lib/training-compare";
import { LINK_DAYS, percentDone, type Prescribed } from "@/lib/training-match";
import { decideRun, maySee } from "@/lib/received-runs.server";
import { loadTraining } from "@/lib/training-record.server";
import { buildResults, resultsSince } from "@/lib/training-results";

const fail = (message: string) => new Response(message, { status: 500 });

/** Previsto e realizado das últimas semanas, para o atleta ou para quem cuida dele. */
export const getTrainingResults = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ studentId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const student = await assertCanManageStudentTraining(data.studentId, context.userId, true);
    const today = todayInBrazil();
    const { items, runs, receivingSince, criteria } = await loadTraining(student, context.userId, {
      from: resultsSince(today),
      to: addDays(planMonday(today), 6),
    });
    return {
      self: student.user_id === context.userId,
      // Quem cuida do atleta não fica sabendo qual das condições falta.
      receiving: receivingSince !== null,
      weeks: buildResults({ today, items, runs, receivingSince, criteria }),
    };
  });

/** Uma corrida, o treino dela e os treinos próximos que podem ser o dela. */
async function linkContext(studentId: string, runId: string, viewer: string) {
  const { student, mode } = await calendarAccess(studentId, viewer);
  const athleteId = student.user_id;
  if (!athleteId || !(await maySee(athleteId, viewer, "activities")))
    throw new Response("Você não pode ver esta corrida.", { status: 403 });
  const { data, error } = await db
    .from("garmin_runs")
    .select("local_date")
    .eq("user_id", athleteId)
    .eq("summary_id", runId)
    .maybeSingle();
  if (error) throw fail("Erro ao carregar a corrida.");
  if (!data) throw new Response("Corrida não encontrada.", { status: 404 });
  const from = addDays(data.local_date, -LINK_DAYS);
  const to = addDays(data.local_date, LINK_DAYS);
  const { items, runs, ftp, criteria } = await loadTraining(student, viewer, { from, to });
  const run = runs.find((r) => r.id === runId);
  if (!run) throw new Response("Corrida não encontrada.", { status: 404 });
  const taken = new Set(runs.filter((r) => r.id !== runId).map((r) => r.ref));
  return {
    athleteId,
    mayDiscard: mode === "full",
    run,
    ftp,
    criteria,
    linked: items.find((i) => i.ref === run.ref) ?? null,
    options: items.filter(
      (i) => i.date >= from && i.date <= to && i.source !== "past" && !taken.has(i.ref),
    ),
  };
}

const runTarget = z.object({ studentId: z.string().uuid(), runId: z.string().min(1).max(200) });

export const getRunLink = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => runTarget.parse(input))
  .handler(async ({ data, context }) => {
    const { run, linked, options, ftp, criteria, mayDiscard } = await linkContext(
      data.studentId,
      data.runId,
      context.userId,
    );
    const view = ({ ref, date, name, minutes, meters }: Prescribed) => ({
      ref,
      date,
      name,
      minutes,
      meters,
    });
    return {
      ref: run.ref,
      linked: linked && {
        ...view(linked),
        percent: percentDone(linked, run),
        pace: comparePace(linked, run, criteria.paceTolerance),
        zones: plannedZones(linked.workout, ftp),
      },
      donePercent: criteria.donePercent,
      mayDiscard,
      options: options.map(view),
    };
  });

/** Escolha da pessoa: um treino, ou nenhum (`ref` nulo). */
export const setRunLink = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    runTarget.extend({ ref: z.string().max(100).nullable() }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { athleteId, options } = await linkContext(data.studentId, data.runId, context.userId);
    const item = data.ref === null ? null : options.find((i) => i.ref === data.ref);
    const saved =
      item !== undefined &&
      (await decideRun({
        athleteId,
        by: context.userId,
        kind: "link",
        decision: "link",
        runId: data.runId,
        item,
      }));
    if (!saved || saved.result !== "ok")
      throw new Response("Este treino não está mais disponível para esta corrida.", {
        status: 409,
      });
    return { id: saved.id };
  });

/** Detalhes de uma corrida. Sem o aceite do atleta, nada além do que a lista já mostra. */
export const getRunDetails = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => runTarget.parse(input))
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
