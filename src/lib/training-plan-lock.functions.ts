import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { canCreateTrainingPlan, TRAINING_PLAN_DISTANCES, type TrainingPlanDistance } from "@/lib/training-plan-access";

/**
 * Distance-independent version of the company-plan gate, for UI that needs
 * to show a lock BEFORE a specific student is selected (the DistanceSelector
 * tabs). Resolves "the viewer's own company" as: their company_members row
 * if they're a coach/staff member, else their own students row's company_id
 * if they're a self-service runner, else no company at all (full access,
 * per "usuário sem empresa mantém acesso completo"). Never trusts a company
 * id from the client — always derived server-side from the authenticated
 * user's own rows.
 *
 * This only drives the visual lock preview on the selector — the real gate
 * is assertCanCreateTrainingPlan (company-permissions.server.ts), enforced
 * per-student at the actual INSERT, plus the DB-level RESTRICTIVE policy.
 */
export const getMyTrainingPlanLocks = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { userId } = context;

    const { data: isAdmin } = await supabaseAdmin.rpc("has_role", { _user_id: userId, _role: "admin" });
    if (isAdmin) return { lockedDistances: [] as TrainingPlanDistance[] };

    const [{ data: membership }, { data: ownStudent }] = await Promise.all([
      supabaseAdmin.from("company_members").select("company_id").eq("user_id", userId).maybeSingle(),
      supabaseAdmin.from("students").select("company_id").eq("user_id", userId).maybeSingle(),
    ]);
    const companyId = membership?.company_id ?? ownStudent?.company_id ?? null;

    let companyPlan: "basico" | "completo" | null = null;
    if (companyId) {
      const { data: company } = await supabaseAdmin.from("companies").select("plan").eq("id", companyId).maybeSingle();
      companyPlan = company?.plan ?? null;
    }

    const lockedDistances = TRAINING_PLAN_DISTANCES.filter(
      (planType) => !canCreateTrainingPlan({ companyPlan, planType, hasCompany: !!companyId, isGlobalAdmin: false }),
    );
    return { lockedDistances };
  });
