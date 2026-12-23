import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { canCustomizeStudentTrainingFromContext, type CustomizeTrainingContext } from "@/lib/customize-training-decision";
import { canCreateTrainingPlan, type TrainingPlanDistance } from "@/lib/training-plan-access";
import { isCompanyAccessActive } from "@/lib/company-access";
import { ATHLETE_PLAN_LOCKED_MESSAGE, isPlanLockedForAthlete } from "@/lib/athlete-plan-lock";

export { canCustomizeStudentTrainingFromContext, type CustomizeTrainingContext };

/**
 * Checks if userId can view or manage training data for a given student.
 * Allowed: global admin, the student's original coach, company member with
 * owner/admin/can_manage_training in an active company.
 * When allowRunner=true, also allows the runner who owns the student profile.
 * Returns the student row on success; throws 403/404 otherwise.
 */
export async function assertCanManageStudentTraining(
  studentId: string,
  userId: string,
  allowRunner = false,
): Promise<{ id: string; coach_id: string | null; user_id: string | null; company_id: string | null }> {
  const { data: student, error } = await supabaseAdmin
    .from("students")
    .select("id, coach_id, user_id, company_id")
    .eq("id", studentId)
    .maybeSingle();
  if (error) throw new Response(error.message, { status: 500 });
  if (!student) throw new Response("Aluno não encontrado", { status: 404 });

  if (student.coach_id === userId) return student;
  if (allowRunner && student.user_id === userId) return student;

  const { data: isAdmin } = await supabaseAdmin.rpc("has_role", { _user_id: userId, _role: "admin" });
  if (isAdmin) return student;

  if (student.company_id) {
    const [{ data: member }, { data: company }] = await Promise.all([
      supabaseAdmin
        .from("company_members")
        .select("role, can_manage_training")
        .eq("company_id", student.company_id)
        .eq("user_id", userId)
        .single(),
      supabaseAdmin
        .from("companies")
        .select("status, expires_at")
        .eq("id", student.company_id)
        .single(),
    ]);

    if (member && company && isCompanyAccessActive({ status: company.status, expiresAt: company.expires_at })) {
      if (member.role === "owner" || member.role === "admin" || member.can_manage_training) {
        return student;
      }
    }
  }

  throw new Response("Forbidden", { status: 403 });
}

/**
 * Whether userId may write the student's plan. Only ever false for an athlete
 * looking at their own profile while a coach is assigned to it — everyone else
 * must already have passed assertCanManageStudentTraining.
 */
export async function canEditStudentPlan(
  student: { id: string; coach_id: string | null; user_id: string | null },
  userId: string,
): Promise<boolean> {
  if (!isPlanLockedForAthlete({ student, viewerId: userId, hasStaffAccess: false })) return true;
  try {
    await assertCanManageStudentTraining(student.id, userId, false);
    return true;
  } catch (err) {
    if (err instanceof Response && err.status === 403) return false;
    throw err;
  }
}

/**
 * O atleta mexendo na própria planilha, sem ser também treinador ou admin: não
 * escolhe o plano atual ao salvar (ver plan-phase-release.ts).
 */
export async function isOwnPlanAthlete(
  student: { user_id: string | null },
  userId: string,
): Promise<boolean> {
  if (student.user_id !== userId) return false;
  const { data, error } = await supabaseAdmin
    .from("user_roles")
    .select("role")
    .eq("user_id", userId)
    .in("role", ["coach", "admin"]);
  if (error) throw new Response("Erro ao verificar permissões.", { status: 500 });
  return !data.length;
}

/** assertCanManageStudentTraining (runner allowed) + the athlete lock above. */
export async function assertCanEditStudentPlan(studentId: string, userId: string) {
  const student = await assertCanManageStudentTraining(studentId, userId, true);
  if (!(await canEditStudentPlan(student, userId))) {
    throw new Response(ATHLETE_PLAN_LOCKED_MESSAGE, { status: 403 });
  }
  return student;
}

/**
 * Returns true if userId may customize (rearrange/edit sessions of) an existing
 * training plan belonging to studentId.
 * Allowed: global admin; owner/admin of the student's active company;
 * the student's original coach (coach_id); any active company member with
 * can_manage_training=true. A coach without that flag who isn't the original
 * coach is rejected — this is what stops a restricted coach from reaching
 * another coach's student via a direct URL. Never allows the runner who owns
 * the student profile. This is the single source of truth for the
 * "Personalizar" feature — both the server functions and the frontend's
 * canCustomizeTraining flag must call this.
 */
export async function canCustomizeStudentTraining(studentId: string, userId: string): Promise<boolean> {
  const { data: student } = await supabaseAdmin
    .from("students")
    .select("coach_id, company_id")
    .eq("id", studentId)
    .maybeSingle();
  if (!student) return false;

  if (student.coach_id === userId) return true;

  const { data: isAdmin } = await supabaseAdmin.rpc("has_role", { _user_id: userId, _role: "admin" });
  if (isAdmin) return true;

  if (!student.company_id) return false;

  const [{ data: member }, { data: company }] = await Promise.all([
    supabaseAdmin
      .from("company_members")
      .select("role, can_manage_training")
      .eq("company_id", student.company_id)
      .eq("user_id", userId)
      .maybeSingle(),
    supabaseAdmin
      .from("companies")
      .select("status, expires_at")
      .eq("id", student.company_id)
      .maybeSingle(),
  ]);

  return canCustomizeStudentTrainingFromContext({
    isOriginalCoach: false,
    isGlobalAdmin: false,
    hasCompany: true,
    companyActive: !!company && isCompanyAccessActive({ status: company.status, expiresAt: company.expires_at }),
    memberRole: member?.role ?? null,
    canManageTraining: member?.can_manage_training === true,
  });
}

/**
 * Throws 403/404 using the same rule as canCustomizeStudentTraining above.
 * Use only for the "Personalizar" flow (getPlanCustomization, savePlanCustomization,
 * savePlanWorkoutOverrides) — do not use for other training-management endpoints.
 */
export async function assertCanCustomizeStudentTraining(
  studentId: string,
  userId: string,
): Promise<{ id: string; coach_id: string | null; user_id: string | null; company_id: string | null }> {
  const { data: student, error } = await supabaseAdmin
    .from("students")
    .select("id, coach_id, user_id, company_id")
    .eq("id", studentId)
    .maybeSingle();
  if (error) throw new Response(error.message, { status: 500 });
  if (!student) throw new Response("Aluno não encontrado", { status: 404 });

  if (!(await canCustomizeStudentTraining(studentId, userId))) {
    throw new Response("Forbidden", { status: 403 });
  }
  return student;
}

/**
 * Throws 403 if userId cannot manage students in companyId.
 * Allowed: global admin, company owner/admin, coach with can_manage_students=true.
 */
export async function assertCanManageStudents(companyId: string, userId: string) {
  const { data: isAdmin } = await supabaseAdmin.rpc("has_role", { _user_id: userId, _role: "admin" });
  if (isAdmin) return;

  const [{ data: member }, { data: company }] = await Promise.all([
    supabaseAdmin
      .from("company_members")
      .select("role, can_manage_students")
      .eq("company_id", companyId)
      .eq("user_id", userId)
      .single(),
    supabaseAdmin
      .from("companies")
      .select("status, expires_at")
      .eq("id", companyId)
      .single(),
  ]);

  if (!member || !company || !isCompanyAccessActive({ status: company.status, expiresAt: company.expires_at })) {
    throw new Response("Forbidden", { status: 403 });
  }
  if (member.role === "owner" || member.role === "admin") return;
  if (member.can_manage_students) return;
  throw new Response("Forbidden: sem permissão para gerenciar alunos", { status: 403 });
}

/**
 * Throws 403 if userId cannot manage training/technical data in companyId.
 * Allowed: global admin, company owner/admin, coach with can_manage_training=true.
 */
export async function assertCanManageTraining(companyId: string, userId: string) {
  const { data: isAdmin } = await supabaseAdmin.rpc("has_role", { _user_id: userId, _role: "admin" });
  if (isAdmin) return;

  const [{ data: member }, { data: company }] = await Promise.all([
    supabaseAdmin
      .from("company_members")
      .select("role, can_manage_training")
      .eq("company_id", companyId)
      .eq("user_id", userId)
      .single(),
    supabaseAdmin
      .from("companies")
      .select("status, expires_at")
      .eq("id", companyId)
      .single(),
  ]);

  if (!member || !company || !isCompanyAccessActive({ status: company.status, expiresAt: company.expires_at })) {
    throw new Response("Forbidden", { status: 403 });
  }
  if (member.role === "owner" || member.role === "admin") return;
  if (member.can_manage_training) return;
  throw new Response("Forbidden: sem permissão para gerenciar treinos", { status: 403 });
}

/**
 * Returns whether userId may create a NEW training_plans row of `planType`
 * for studentId's company — never throws (returns false for a student that
 * doesn't exist). Non-throwing sibling of assertCanCreateTrainingPlan below,
 * same relationship as canCustomizeStudentTraining /
 * assertCanCustomizeStudentTraining above: used by the "get config" reads
 * (getPlanilhaNkmData) to decide whether to render the creation form or the
 * "Disponível no Plano Completo" lock — an existing plan is always shown
 * regardless of this result, since editing an existing row is never gated
 * (see training-plan-access.ts).
 *
 * companyId is always derived here from the student's own row — never
 * accept it as a parameter from the caller/client.
 */
export async function canUserCreateTrainingPlan(
  studentId: string,
  userId: string,
  planType: TrainingPlanDistance,
): Promise<boolean> {
  const { data: student } = await supabaseAdmin
    .from("students")
    .select("company_id")
    .eq("id", studentId)
    .maybeSingle();
  if (!student) return false;

  const { data: isAdmin } = await supabaseAdmin.rpc("has_role", { _user_id: userId, _role: "admin" });

  let companyPlan: "basico" | "completo" | null = null;
  if (student.company_id) {
    const { data: company } = await supabaseAdmin
      .from("companies")
      .select("plan")
      .eq("id", student.company_id)
      .maybeSingle();
    companyPlan = company?.plan ?? null;
  }

  return canCreateTrainingPlan({
    companyPlan,
    planType,
    hasCompany: !!student.company_id,
    isGlobalAdmin: !!isAdmin,
  });
}

/**
 * Throws 403 if creating a NEW training_plans row of `planType` is not
 * allowed for studentId's company. This is the ONLY thing it checks — it
 * does not re-validate whether userId may manage this student at all
 * (assertCanManageStudentTraining, called earlier in every caller, already
 * did that). Call this immediately before an INSERT into training_plans,
 * never before an UPDATE of an existing row — editing, personalizing,
 * changing dates, archiving and reactivating an existing plan must keep
 * working after a downgrade (see training-plan-access.ts).
 */
export async function assertCanCreateTrainingPlan(
  studentId: string,
  userId: string,
  planType: TrainingPlanDistance,
): Promise<void> {
  const { data: student, error } = await supabaseAdmin
    .from("students")
    .select("id")
    .eq("id", studentId)
    .maybeSingle();
  if (error) throw new Response(error.message, { status: 500 });
  if (!student) throw new Response("Aluno não encontrado", { status: 404 });

  if (!(await canUserCreateTrainingPlan(studentId, userId, planType))) {
    throw new Response("Esta distância está disponível apenas no Plano Completo.", { status: 403 });
  }
}
