import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { assertCanManageTraining } from "@/lib/company-permissions.server";
import { criteriaSchema } from "@/lib/training-match";
import { calendarDb as db } from "@/lib/training-calendar.server";
import { loadCriteria } from "@/lib/training-record.server";

const company = z.object({ companyId: z.string().uuid() });

/** Os critérios valem para todos os alunos: só dono e administrador da assessoria mudam. */
async function assertCompanyManager(companyId: string, userId: string) {
  await assertCanManageTraining(companyId, userId);
  const { data, error } = await db
    .from("company_members")
    .select("role")
    .eq("company_id", companyId)
    .eq("user_id", userId)
    .in("role", ["owner", "admin"])
    .limit(1);
  if (error) throw new Response("Erro ao verificar a permissão.", { status: 500 });
  if (data.length === 0)
    throw new Response("Só o dono ou administrador da assessoria muda os critérios.", {
      status: 403,
    });
}

export const getTrainingCriteria = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => company.parse(input))
  .handler(async ({ data, context }) => {
    await assertCompanyManager(data.companyId, context.userId);
    return loadCriteria(data.companyId);
  });

export const saveTrainingCriteria = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => company.extend({ criteria: criteriaSchema }).parse(input))
  .handler(async ({ data, context }) => {
    await assertCompanyManager(data.companyId, context.userId);
    const { donePercent, matchMin, matchMax, paceTolerance } = data.criteria;
    const { error } = await db.from("company_training_criteria").upsert({
      company_id: data.companyId,
      done_percent: donePercent,
      match_min: matchMin,
      match_max: matchMax,
      pace_tolerance: paceTolerance,
      updated_by: context.userId,
      updated_at: new Date().toISOString(),
    });
    if (error) throw new Response("Não foi possível salvar os critérios.", { status: 500 });
    return { ok: true as const };
  });
