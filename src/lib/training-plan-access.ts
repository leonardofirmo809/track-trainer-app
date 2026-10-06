// Pure, dependency-free by design — imported both by company-permissions.server.ts
// (runtime) and by its unit test (which can't resolve the "@/" alias or touch
// Supabase without a bundler). Keep this file free of imports. Mirrors the
// shape of customize-training-decision.ts.
//
// This is the single place that knows "which training-plan distances does
// this company's commercial plan unlock" — every server function that
// creates a NEW training_plans row must go through it (via
// assertCanCreateTrainingPlan in company-permissions.server.ts), instead of
// re-deriving the rule locally. It only governs CREATION of new rows — an
// existing row (viewing, editing, personalizing, changing dates, archiving,
// reactivating) is never subject to this check; see
// company_plan_allows_new_training_plan in the Fase 2 migration for the
// database-level mirror of this exact rule.

export const TRAINING_PLAN_DISTANCES = ["5km", "10km", "21km", "42km"] as const;
export type TrainingPlanDistance = (typeof TRAINING_PLAN_DISTANCES)[number];

export type TrainingPlanCompanyPlan = "basico" | "completo";

export interface CanCreateTrainingPlanContext {
  /** The student's company's commercial plan, or null when hasCompany is false. */
  companyPlan: TrainingPlanCompanyPlan | null;
  planType: TrainingPlanDistance;
  hasCompany: boolean;
  isGlobalAdmin: boolean;
}

/**
 * Pure decision for "pode criar uma NOVA linha de training_plans com esta
 * distância?". Precedence: admin global > sem empresa > 0–5 km > plano da
 * empresa. Only 10/21/42 km on a Plano Básico company is ever rejected.
 */
export function canCreateTrainingPlan(ctx: CanCreateTrainingPlanContext): boolean {
  if (ctx.isGlobalAdmin) return true;
  if (!ctx.hasCompany) return true;
  if (ctx.planType === "5km") return true;
  return ctx.companyPlan === "completo";
}
