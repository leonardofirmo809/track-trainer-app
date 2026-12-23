import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Json } from "@/integrations/supabase/types";
import { assertCanEditStudentPlan } from "@/lib/company-permissions.server";
import { nextPlanStart, planCount, releasedPhase } from "@/lib/plan-phase-release";
import { TRAINING_PLAN_DISTANCES } from "@/lib/training-plan-access";

/** O corredor sem treinador conclui o plano atual e abre o próximo. */
export const completePlanPhase = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        studentId: z.string().uuid(),
        planType: z.enum(TRAINING_PLAN_DISTANCES),
        // O plano que a tela mostrava: um segundo toque não pula outro.
        phase: z.number().int().min(1).max(5),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    // Com treinador atribuído, recusa aqui: quem libera é ele.
    const student = await assertCanEditStudentPlan(data.studentId, context.userId);
    if (student.user_id !== context.userId)
      throw new Response("Só o próprio atleta conclui o plano dele.", { status: 403 });

    const { data: plans, error } = await supabaseAdmin
      .from("training_plans")
      .select("id, payload, end_date, updated_at")
      .eq("student_id", student.id)
      .eq("plan_type", data.planType)
      .eq("status", "ativa")
      .order("updated_at", { ascending: false })
      .limit(1);
    if (error) throw new Response("Erro ao carregar a planilha.", { status: 500 });
    const plan = plans?.[0];
    if (!plan) throw new Response("Planilha não encontrada.", { status: 404 });
    if (releasedPhase(plan.payload, data.planType) !== data.phase)
      throw new Response("Este plano já foi concluído. Atualize a página.", { status: 409 });
    if (data.phase >= planCount(data.planType))
      throw new Response("Este já é o último plano.", { status: 400 });

    const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
    const startDate = nextPlanStart(today);
    const { data: updated, error: updateError } = await supabaseAdmin
      .from("training_plans")
      .update({
        payload: { ...(plan.payload as Record<string, Json>), currentPhase: data.phase + 1 },
        // As semanas recomeçam: sem isso o plano novo abriria no meio.
        start_date: startDate,
        ...(plan.end_date && plan.end_date < startDate ? { end_date: null } : {}),
        updated_at: new Date().toISOString(),
      })
      .eq("id", plan.id)
      .eq("updated_at", plan.updated_at)
      .select("id");
    if (updateError) throw new Response("Não foi possível abrir o próximo plano.", { status: 500 });
    if (!updated?.length)
      throw new Response("A planilha mudou enquanto isso. Atualize a página.", { status: 409 });
    return { phase: data.phase + 1, startDate };
  });
