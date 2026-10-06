// Pure, dependency-free by design — imported by admin-companies.functions.ts,
// by the admin/empresas UI, and by its unit test (which can't resolve the
// "@/" alias or touch Supabase without a bundler). Keep this file free of
// imports. Mirrors the shape of customize-training-decision.ts.

export const COMPANY_PLAN_VALUES = ["basico", "completo"] as const;
export type CompanyPlan = (typeof COMPANY_PLAN_VALUES)[number];

export const COMPANY_PLAN_LABEL: Record<CompanyPlan, string> = {
  basico: "Plano Básico",
  completo: "Plano Completo",
};

export interface PlanChangeDecision {
  /** false only when nextPlan === currentPlan — every other pair is allowed. */
  ok: boolean;
  direction: "upgrade" | "downgrade" | "same";
  error?: string;
}

/**
 * Pure decision for "esta alteração de plano pode ser enviada?". Only two
 * plans exist today, so the only rejected case is "same plan" — the UI uses
 * `direction` to label the action as upgrade/downgrade *before* calling the
 * server. update_company_plan (RPC) re-applies this exact rule server-side
 * using the plan it reads from the database — never the one sent by the
 * client — so this function is the shared vocabulary, not the authority.
 */
export function decidePlanChange(
  currentPlan: CompanyPlan,
  nextPlan: CompanyPlan,
): PlanChangeDecision {
  if (currentPlan === nextPlan) {
    return {
      ok: false,
      direction: "same",
      error: `A empresa já está no ${COMPANY_PLAN_LABEL[currentPlan]}.`,
    };
  }
  const direction = currentPlan === "basico" && nextPlan === "completo" ? "upgrade" : "downgrade";
  return { ok: true, direction };
}
