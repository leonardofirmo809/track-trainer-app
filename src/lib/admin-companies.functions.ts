import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { COMPANY_PLAN_VALUES } from "@/lib/company-plan";
import { BILLING_CYCLE_VALUES } from "@/lib/company-validity";
import { isCompanyAccessActive } from "@/lib/company-access";

async function assertGlobalAdmin(userId: string) {
  const { data: isAdmin } = await supabaseAdmin.rpc("has_role", { _user_id: userId, _role: "admin" });
  if (!isAdmin) throw new Response("Forbidden", { status: 403 });
}

// ── listCompanies ─────────────────────────────────────────────────────────────
//
// Returns every company (no pagination today — see the "Empresas" screen,
// which already just dumps the full result into a table) plus `memberEmails`
// per company, so the admin UI can filter client-side by company name OR by
// any linked user's e-mail without a separate search endpoint — same
// "fetch everything, join in JS" idiom already used by listCompanyMembers/
// listCompanyPlanHistory below (auth.admin.listUsers has no server-side
// e-mail filter in this codebase).

export const listCompanies = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertGlobalAdmin(context.userId);

    const [{ data, error }, { data: authData }, { data: memberships }] = await Promise.all([
      supabaseAdmin
        .from("companies")
        .select("id, name, slug, status, plan, billing_cycle, expires_at, created_at")
        .order("created_at", { ascending: false }),
      supabaseAdmin.auth.admin.listUsers({ perPage: 1000 }),
      supabaseAdmin.from("company_members").select("company_id, user_id"),
    ]);

    if (error) throw new Response(error.message, { status: 500 });

    const emailMap = Object.fromEntries((authData?.users ?? []).map((u) => [u.id, u.email ?? ""]));
    const emailsByCompany = new Map<string, string[]>();
    for (const m of memberships ?? []) {
      const email = emailMap[m.user_id];
      if (!email) continue;
      const list = emailsByCompany.get(m.company_id) ?? [];
      list.push(email);
      emailsByCompany.set(m.company_id, list);
    }

    return (data ?? []).map((c) => ({ ...c, memberEmails: emailsByCompany.get(c.id) ?? [] }));
  });

// ── createCompany ─────────────────────────────────────────────────────────────
//
// `plan` and `billingCycle` are both required (no `.optional()`, no
// default) — this is the first of four independent layers that stop a
// company from ever getting a silent default plan/validity: (1) the "Criar
// empresa" button stays disabled until both are picked, (2) this Zod schema
// rejects a missing/invalid value, (3) the create_company_with_plan RPC has
// no default for _plan/_billing_cycle either, (4) companies.plan/
// billing_cycle/expires_at are NOT NULL with no DEFAULT at the DB level.

const createSchema = z.object({
  name: z.string().trim().min(2).max(150),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]+$/, "Slug: somente letras minúsculas, números e hífens.")
    .max(80)
    .optional(),
  plan: z.enum(COMPANY_PLAN_VALUES),
  billingCycle: z.enum(BILLING_CYCLE_VALUES),
});

export const createCompany = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => createSchema.parse(input))
  .handler(async ({ data, context }) => {
    await assertGlobalAdmin(context.userId);

    // create_company_with_plan is SECURITY DEFINER and checks
    // has_role(auth.uid(), 'admin') itself — it must be called through the
    // caller's own authenticated session (context.supabase), not the service
    // role client, otherwise auth.uid() would be NULL inside the function and
    // the RPC's own authorization check would always fail. assertGlobalAdmin
    // above is a fast, explicit pre-check; the RPC is the real, independent
    // enforcement — this is not "service role standing in for authorization".
    // expires_at is never sent by the client — the RPC computes it from
    // _billing_cycle + now() inside its own transaction.
    const { data: company, error } = await context.supabase
      .rpc("create_company_with_plan", {
        _name: data.name,
        _plan: data.plan,
        _billing_cycle: data.billingCycle,
        _slug: data.slug || undefined,
      })
      .single();

    if (error) {
      const msg = error.code === "23505" ? "Já existe uma empresa com este slug." : error.message;
      throw new Response(msg, { status: 400 });
    }
    return company;
  });

// ── updateCompanyPlan ────────────────────────────────────────────────────────
//
// Deliberately separate from updateCompany (name/slug/status): a plan change
// always has to go through update_company_plan so it is always paired with a
// company_plan_history row, atomically. previous_plan is never taken from the
// client — the RPC reads it from the database inside the same transaction.

const updatePlanSchema = z.object({
  companyId: z.string().uuid(),
  plan: z.enum(COMPANY_PLAN_VALUES),
  reason: z.string().trim().max(500).optional(),
});

export const updateCompanyPlan = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => updatePlanSchema.parse(input))
  .handler(async ({ data, context }) => {
    await assertGlobalAdmin(context.userId);

    // Same reasoning as createCompany above: must run through the user's own
    // session so auth.uid() resolves inside update_company_plan.
    const { data: company, error } = await context.supabase
      .rpc("update_company_plan", {
        _company_id: data.companyId,
        _new_plan: data.plan,
        _reason: data.reason || undefined,
      })
      .single();

    if (error) throw new Response(error.message, { status: 400 });
    return company;
  });

// ── listCompanyPlanHistory ───────────────────────────────────────────────────

const companyPlanHistorySchema = z.object({ companyId: z.string().uuid() });

export const listCompanyPlanHistory = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => companyPlanHistorySchema.parse(input))
  .handler(async ({ data, context }) => {
    await assertGlobalAdmin(context.userId);

    const { data: rows, error } = await supabaseAdmin
      .from("company_plan_history")
      .select("id, previous_plan, new_plan, changed_by, reason, origin, created_at")
      .eq("company_id", data.companyId)
      .order("created_at", { ascending: false });

    if (error) throw new Response(error.message, { status: 500 });

    // Resolve changed_by -> email/name the same way listCompanyMembers does:
    // via the admin auth API + profiles, never a client-side join into
    // auth.users.
    const [{ data: authData }, { data: profiles }] = await Promise.all([
      supabaseAdmin.auth.admin.listUsers({ perPage: 1000 }),
      supabaseAdmin.from("profiles").select("id, full_name"),
    ]);
    const emailMap = Object.fromEntries((authData?.users ?? []).map((u) => [u.id, u.email ?? ""]));
    const nameMap = Object.fromEntries((profiles ?? []).map((p) => [p.id, p.full_name]));

    return (rows ?? []).map((r) => ({
      ...r,
      changed_by_email: r.changed_by ? (emailMap[r.changed_by] ?? "") : null,
      changed_by_name: r.changed_by ? (nameMap[r.changed_by] ?? null) : null,
    }));
  });

// ── listCompanyValidityHistory ───────────────────────────────────────────────

export const listCompanyValidityHistory = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => companyPlanHistorySchema.parse(input))
  .handler(async ({ data, context }) => {
    await assertGlobalAdmin(context.userId);

    const { data: rows, error } = await supabaseAdmin
      .from("company_validity_history")
      .select("id, previous_expires_at, new_expires_at, billing_cycle, changed_by, reason, origin, created_at")
      .eq("company_id", data.companyId)
      .order("created_at", { ascending: false });

    if (error) throw new Response(error.message, { status: 500 });

    const [{ data: authData }, { data: profiles }] = await Promise.all([
      supabaseAdmin.auth.admin.listUsers({ perPage: 1000 }),
      supabaseAdmin.from("profiles").select("id, full_name"),
    ]);
    const emailMap = Object.fromEntries((authData?.users ?? []).map((u) => [u.id, u.email ?? ""]));
    const nameMap = Object.fromEntries((profiles ?? []).map((p) => [p.id, p.full_name]));

    return (rows ?? []).map((r) => ({
      ...r,
      changed_by_email: r.changed_by ? (emailMap[r.changed_by] ?? "") : null,
      changed_by_name: r.changed_by ? (nameMap[r.changed_by] ?? null) : null,
    }));
  });

// ── renewCompanyAccess ────────────────────────────────────────────────────────
//
// Only path that can move companies.expires_at forward. Never accepts the new
// expiry from the client — renew_company_access (RPC) always recomputes it
// from the row it reads inside its own transaction (current expires_at if
// still active, now() if already expired) plus the chosen cycle.

const renewSchema = z.object({
  companyId: z.string().uuid(),
  billingCycle: z.enum(BILLING_CYCLE_VALUES),
  reason: z.string().trim().max(500).optional(),
});

export const renewCompanyAccess = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => renewSchema.parse(input))
  .handler(async ({ data, context }) => {
    await assertGlobalAdmin(context.userId);

    // Same reasoning as createCompany/updateCompanyPlan above: must run
    // through the user's own session so auth.uid() resolves inside
    // renew_company_access.
    const { data: company, error } = await context.supabase
      .rpc("renew_company_access", {
        _company_id: data.companyId,
        _billing_cycle: data.billingCycle,
        _reason: data.reason || undefined,
      })
      .single();

    if (error) throw new Response(error.message, { status: 400 });
    return company;
  });

// ── updateCompany ─────────────────────────────────────────────────────────────

const updateSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(2).max(150),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]+$/, "Slug: somente letras minúsculas, números e hífens.")
    .max(80)
    .optional()
    .or(z.literal("")),
  status: z.enum(["active", "inactive"]),
});

export const updateCompany = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => updateSchema.parse(input))
  .handler(async ({ data, context }) => {
    await assertGlobalAdmin(context.userId);

    const { error } = await supabaseAdmin
      .from("companies")
      .update({ name: data.name, slug: data.slug || null, status: data.status })
      .eq("id", data.id);

    if (error) {
      const msg = error.code === "23505" ? "Já existe uma empresa com este slug." : error.message;
      throw new Response(msg, { status: 400 });
    }
    return { ok: true as const };
  });

// ── listCompanyMembers ────────────────────────────────────────────────────────

const companyIdSchema = z.object({ companyId: z.string().uuid() });

export const listCompanyMembers = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => companyIdSchema.parse(input))
  .handler(async ({ data, context }) => {
    await assertGlobalAdmin(context.userId);

    const { data: members, error } = await supabaseAdmin
      .from("company_members")
      .select("id, user_id, role, can_manage_students, can_manage_training, created_at")
      .eq("company_id", data.companyId)
      .order("created_at", { ascending: true });

    if (error) throw new Response(error.message, { status: 500 });

    const [{ data: authData }, { data: profiles }] = await Promise.all([
      supabaseAdmin.auth.admin.listUsers({ perPage: 1000 }),
      supabaseAdmin.from("profiles").select("id, full_name"),
    ]);

    const emailMap = Object.fromEntries((authData?.users ?? []).map((u) => [u.id, u.email ?? ""]));
    const nameMap = Object.fromEntries((profiles ?? []).map((p) => [p.id, p.full_name]));

    return (members ?? []).map((m) => ({
      id: m.id,
      user_id: m.user_id,
      role: m.role,
      can_manage_students: m.can_manage_students,
      can_manage_training: m.can_manage_training,
      created_at: m.created_at,
      email: emailMap[m.user_id] ?? "",
      full_name: nameMap[m.user_id] ?? null,
    }));
  });

// ── addCompanyMember ──────────────────────────────────────────────────────────

const addMemberSchema = z.object({
  companyId: z.string().uuid(),
  userId: z.string().uuid(),
  role: z.enum(["owner", "admin", "coach"]),
});

export const addCompanyMember = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => addMemberSchema.parse(input))
  .handler(async ({ data, context }) => {
    await assertGlobalAdmin(context.userId);

    const { data: user, error: userErr } = await supabaseAdmin.auth.admin.getUserById(data.userId);
    if (userErr || !user?.user) throw new Response("Usuário não encontrado.", { status: 404 });

    // Empresa vencida/inativa não pode receber novos vínculos — mesma regra
    // já aplicada em transfer_coach_to_company/assign_runner_company (RPCs).
    // Esta é a única via que cria vínculo em company_members sem passar por
    // nenhuma das duas, então precisa da própria checagem aqui.
    const { data: company } = await supabaseAdmin
      .from("companies")
      .select("status, expires_at")
      .eq("id", data.companyId)
      .maybeSingle();
    if (!company || !isCompanyAccessActive({ status: company.status, expiresAt: company.expires_at })) {
      throw new Response("Empresa de destino não está ativa ou está com o acesso vencido.", { status: 400 });
    }

    // upsert: se já é membro, atualiza o papel
    const { error } = await supabaseAdmin
      .from("company_members")
      .upsert(
        { company_id: data.companyId, user_id: data.userId, role: data.role },
        { onConflict: "company_id,user_id" },
      );

    if (error) throw new Response(error.message, { status: 500 });
    return { ok: true as const };
  });

// ── removeCompanyMember ───────────────────────────────────────────────────────

const removeMemberSchema = z.object({
  companyId: z.string().uuid(),
  userId: z.string().uuid(),
});

export const removeCompanyMember = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => removeMemberSchema.parse(input))
  .handler(async ({ data, context }) => {
    await assertGlobalAdmin(context.userId);

    const { error } = await supabaseAdmin
      .from("company_members")
      .delete()
      .eq("company_id", data.companyId)
      .eq("user_id", data.userId);

    if (error) throw new Response(error.message, { status: 500 });
    return { ok: true as const };
  });

// ── updateCompanyMemberRole ───────────────────────────────────────────────────

const updateMemberRoleSchema = z.object({
  companyId: z.string().uuid(),
  userId: z.string().uuid(),
  role: z.enum(["owner", "admin", "coach"]),
});

export const updateCompanyMemberRole = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => updateMemberRoleSchema.parse(input))
  .handler(async ({ data, context }) => {
    await assertGlobalAdmin(context.userId);

    const { error } = await supabaseAdmin
      .from("company_members")
      .update({ role: data.role })
      .eq("company_id", data.companyId)
      .eq("user_id", data.userId);

    if (error) throw new Response(error.message, { status: 500 });
    return { ok: true as const };
  });

// ── updateCompanyMemberPermissions ────────────────────────────────────────────

const updatePermissionsSchema = z.object({
  companyId: z.string().uuid(),
  userId: z.string().uuid(),
  canManageStudents: z.boolean(),
  canManageTraining: z.boolean(),
});

export const updateCompanyMemberPermissions = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => updatePermissionsSchema.parse(input))
  .handler(async ({ data, context }) => {
    await assertGlobalAdmin(context.userId);

    const { error } = await supabaseAdmin
      .from("company_members")
      .update({
        can_manage_students: data.canManageStudents,
        can_manage_training: data.canManageTraining,
      })
      .eq("company_id", data.companyId)
      .eq("user_id", data.userId);

    if (error) throw new Response(error.message, { status: 500 });
    return { ok: true as const };
  });
