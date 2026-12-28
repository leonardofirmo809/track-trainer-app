import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { isGarminEnabledFor } from "@/lib/garmin-feature";
import { addDays, todayInBrazil } from "@/lib/plan-moves";
import { decideRun, maySee, runsLeftForLater, undoDecision } from "@/lib/received-runs.server";
import {
  linkIssues,
  reviewDecision,
  reviewIssue,
  type RawReview,
  type ReviewIssue,
} from "@/lib/run-review";
import { calendarAccess, calendarDb as db } from "@/lib/training-calendar.server";
import { loadTraining } from "@/lib/training-record.server";
import { resultsSince } from "@/lib/training-results";

const fail = (message: string, status = 500) => new Response(message, { status });
const studentId = z.string().uuid();
const runId = z.string().min(1).max(200);
const REVIEW_DAYS = 90;

/** Sem atleta: os da assessoria de quem está vendo. */
export const getRunReview = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ studentId: studentId.optional() }).parse(input))
  .handler(async ({ data, context }) => {
    const access = data.studentId ? await calendarAccess(data.studentId, context.userId) : null;
    const today = todayInBrazil();
    const { data: raw, error } = await db.rpc("garmin_review", {
      _viewer: context.userId,
      _student: data.studentId ?? null,
      _since: addDays(today, -REVIEW_DAYS),
      _unlinked_since: resultsSince(today),
    });
    if (error) throw fail("Erro ao carregar as corridas para revisar.");
    const review = raw as RawReview;
    const enabled = (x: { athleteId: string }) =>
      isGarminEnabledFor(x.athleteId, process.env.GARMIN_TEST_USER_IDS);
    return {
      // O aluno com treinador liga a corrida ao treino; o resto quem decide é o treinador.
      full: !access || access.mode === "full",
      issues: review.issues.filter(enabled).map(reviewIssue),
      decisions: review.decisions.filter(enabled).map(reviewDecision),
      /** Atletas em que pode haver dúvida sobre o treino; ver getLinkReview. */
      unlinked: review.unlinked.filter(enabled).map((u) => u.studentId),
    };
  });

/** Dúvidas sobre o treino. Poucos atletas por vez: cada um exige montar o previsto dele. */
export const getLinkReview = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ studentIds: z.array(studentId).min(1).max(4) }).parse(input),
  )
  .handler(async ({ data, context }): Promise<ReviewIssue[]> => {
    const today = todayInBrazil();
    const from = resultsSince(today);
    const lists = await Promise.all(
      data.studentIds.map(async (id) => {
        const { student } = await calendarAccess(id, context.userId);
        if (!student.user_id || !(await maySee(student.user_id, context.userId, "activities")))
          return [];
        const [{ items, runs, criteria, receivingSince }, name, later] = await Promise.all([
          loadTraining(student, context.userId, { from, to: today }),
          db.from("students").select("full_name").eq("id", id).single(),
          runsLeftForLater(student.user_id),
        ]);
        if (name.error) throw fail("Erro ao carregar o atleta.");
        return linkIssues({
          student: { id, name: name.data.full_name },
          items,
          runs,
          from,
          today,
          receivingSince,
          criteria,
          later,
        });
      }),
    );
    return lists.flat();
  });

const RESULT: Record<string, [message: string, status: number]> = {
  already: ["Esta dúvida já foi resolvida. A lista foi atualizada.", 409],
  unavailable: ["Esta corrida mudou enquanto isso. A lista foi atualizada; confira de novo.", 409],
  changed: ["Há uma decisão mais nova sobre esta corrida. Desfaça a mais nova primeiro.", 409],
  not_allowed: ["Você não pode decidir sobre esta corrida.", 403],
};

const choice = z.union([
  z.object({
    kind: z.literal("versions"),
    decision: z.literal("version"),
    runId,
    versionId: z.number().int().positive().nullable(),
  }),
  z.object({
    kind: z.literal("overlap"),
    decision: z.enum(["keep_one", "keep_both", "later"]),
    runId,
    otherId: runId,
  }),
  z.object({ kind: z.enum(["versions", "link"]), decision: z.literal("later"), runId }),
  z.object({ kind: z.literal("run"), decision: z.literal("discard"), runId }),
]);
export type RunChoice = z.infer<typeof choice>;

/** Decide sobre uma corrida. Em keep_one, vale `runId` e `otherId` deixa de contar. */
export const decideRunReview = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ studentId, choice }).parse(input))
  .handler(async ({ data, context }) => {
    const { student, mode } = await calendarAccess(data.studentId, context.userId);
    if (!student.user_id || (mode !== "full" && data.choice.kind !== "link"))
      throw fail("Só o seu treinador pode decidir isso.", 403);
    if (!(await maySee(student.user_id, context.userId, "activities")))
      throw fail(...RESULT.not_allowed);
    const c = data.choice;
    const { result, id } = await decideRun({
      athleteId: student.user_id,
      by: context.userId,
      kind: c.kind,
      decision: c.decision,
      runId: c.runId,
      otherId: "otherId" in c ? c.otherId : null,
      versionId: "versionId" in c ? c.versionId : null,
    });
    if (result !== "ok") throw fail(...RESULT[result]);
    return { id };
  });

export const undoRunDecision = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ studentId, id: z.number().int().positive() }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { student, mode } = await calendarAccess(data.studentId, context.userId);
    if (!student.user_id || !(await maySee(student.user_id, context.userId, "activities")))
      throw fail(...RESULT.not_allowed);
    if (mode !== "full") {
      const { data: own, error } = await db
        .from("garmin_run_decisions")
        .select("id")
        .eq("id", data.id)
        .eq("user_id", student.user_id)
        .eq("decided_by", context.userId)
        .eq("kind", "link")
        .maybeSingle();
      if (error) throw fail("Não foi possível desfazer. Tente de novo.");
      if (!own) throw fail("Só o seu treinador pode desfazer isso.", 403);
    }
    const { result, partial } = await undoDecision(student.user_id, context.userId, data.id);
    if (result !== "ok") throw fail(...RESULT[result]);
    return { partial };
  });
