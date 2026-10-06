import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { COMPANY_PLAN_VALUES } from "@/lib/company-plan";
import { BILLING_CYCLE_VALUES } from "@/lib/company-validity";

async function assertGlobalAdmin(userId: string) {
  const { data: isAdmin } = await supabaseAdmin.rpc("has_role", { _user_id: userId, _role: "admin" });
  if (!isAdmin) throw new Response("Forbidden", { status: 403 });
}

// ── getUserCompanyContext ────────────────────────────────────────────────────
//
// Tudo que o diálogo "Gerenciar empresa" precisa para um usuário específico:
// papéis reais (nunca confiar no que a tela de listagem já tinha em cache),
// vínculo atual em company_members (se for treinador) e/ou o cadastro
// próprio em students (se for corredor — coach+runner também pode ter os
// dois, o front decide qual fluxo mostrar com base em isCoach/isRunner).

const userIdSchema = z.object({ userId: z.string().uuid() });

export const getUserCompanyContext = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => userIdSchema.parse(input))
  .handler(async ({ data, context }) => {
    await assertGlobalAdmin(context.userId);

    const [{ data: roles }, { data: membership }, { data: studentRow }] = await Promise.all([
      supabaseAdmin.from("user_roles").select("role").eq("user_id", data.userId),
      supabaseAdmin
        .from("company_members")
        .select("company_id, role, companies(name, status)")
        .eq("user_id", data.userId)
        .maybeSingle(),
      supabaseAdmin
        .from("students")
        .select("id, full_name, company_id, companies(name, status)")
        .eq("user_id", data.userId)
        .maybeSingle(),
    ]);

    const roleList = (roles ?? []).map((r) => r.role as string);

    return {
      roles: roleList,
      isAdmin: roleList.includes("admin"),
      isCoach: roleList.includes("coach"),
      isRunner: roleList.includes("runner"),
      companyMembership: membership
        ? {
            companyId: membership.company_id,
            role: membership.role as "owner" | "admin" | "coach",
            companyName: membership.companies?.name ?? null,
          }
        : null,
      runnerStudent: studentRow
        ? {
            studentId: studentRow.id,
            fullName: studentRow.full_name,
            companyId: studentRow.company_id,
            companyName: studentRow.companies?.name ?? null,
          }
        : null,
    };
  });

// ── createCompanyAndLinkCoach ────────────────────────────────────────────────
//
// create_company_and_link_coach é SECURITY DEFINER e checa
// has_role(auth.uid(), 'admin') internamente — precisa rodar pela sessão do
// próprio admin (context.supabase), senão auth.uid() seria NULL dentro da
// função.

const createCompanyForCoachSchema = z.object({
  coachUserId: z.string().uuid(),
  companyName: z.string().trim().min(2).max(150),
  plan: z.enum(COMPANY_PLAN_VALUES),
  billingCycle: z.enum(BILLING_CYCLE_VALUES),
  studentIds: z.array(z.string().uuid()).default([]),
});

export const createCompanyAndLinkCoach = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => createCompanyForCoachSchema.parse(input))
  .handler(async ({ data, context }) => {
    await assertGlobalAdmin(context.userId);

    const { data: result, error } = await context.supabase
      .rpc("create_company_and_link_coach", {
        _coach_user_id: data.coachUserId,
        _company_name: data.companyName,
        _plan: data.plan,
        _billing_cycle: data.billingCycle,
        _student_ids: data.studentIds,
      })
      .single();

    if (error) throw new Response(error.message, { status: 400 });
    return result;
  });

// ── assignRunnerCompany ──────────────────────────────────────────────────────
//
// Vincula (empresa existente), transfere (troca de empresa) ou remove
// (targetCompanyId ausente/null) o vínculo de um corredor — sempre só via
// students.company_id, nunca company_members.

const assignRunnerCompanySchema = z.object({
  runnerUserId: z.string().uuid(),
  targetCompanyId: z.string().uuid().nullable(),
});

export const assignRunnerCompany = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => assignRunnerCompanySchema.parse(input))
  .handler(async ({ data, context }) => {
    await assertGlobalAdmin(context.userId);

    const { data: result, error } = await context.supabase
      .rpc("assign_runner_company", {
        _runner_user_id: data.runnerUserId,
        _target_company_id: data.targetCompanyId ?? undefined,
      })
      .single();

    if (error) throw new Response(error.message, { status: 400 });
    return result;
  });

// ── createCompanyForRunner ───────────────────────────────────────────────────

const createCompanyForRunnerSchema = z.object({
  runnerUserId: z.string().uuid(),
  companyName: z.string().trim().min(2).max(150),
  plan: z.enum(COMPANY_PLAN_VALUES),
  billingCycle: z.enum(BILLING_CYCLE_VALUES),
});

export const createCompanyForRunner = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => createCompanyForRunnerSchema.parse(input))
  .handler(async ({ data, context }) => {
    await assertGlobalAdmin(context.userId);

    const { data: result, error } = await context.supabase
      .rpc("create_company_for_runner", {
        _runner_user_id: data.runnerUserId,
        _company_name: data.companyName,
        _plan: data.plan,
        _billing_cycle: data.billingCycle,
      })
      .single();

    if (error) throw new Response(error.message, { status: 400 });
    return result;
  });
