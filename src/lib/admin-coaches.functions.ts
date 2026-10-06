import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { COMPANY_PLAN_VALUES } from "@/lib/company-plan";
import { BILLING_CYCLE_VALUES } from "@/lib/company-validity";
import { provisionCoach, ProvisioningError } from "@/lib/coach-provisioning";

// `plan` e `billingCycle` são obrigatórios (sem `.optional()`, sem default):
// todo treinador novo recebe uma empresa própria no plano/ciclo escolhidos
// pelo admin — nunca um valor padrão silencioso. Mesma garantia em 3 camadas
// de createCompany em admin-companies.functions.ts: (1) botão "Criar conta"
// fica desabilitado sem plano/validade escolhidos, (2) este schema rejeita
// ausência/valor inválido, (3) create_coach_with_company não tem default
// para _plan/_billing_cycle.
const schema = z.object({
  fullName: z.string().trim().min(2).max(100),
  email: z.string().trim().toLowerCase().email().max(255),
  password: z.string().min(8).max(72),
  plan: z.enum(COMPANY_PLAN_VALUES),
  billingCycle: z.enum(BILLING_CYCLE_VALUES),
});

export const createCoachAccount = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => schema.parse(input))
  .handler(async ({ data, context }) => {
    const { userId } = context;

    const { data: isAdmin, error: roleErr } = await supabaseAdmin.rpc("has_role", {
      _user_id: userId,
      _role: "admin",
    });
    if (roleErr) throw new Response(roleErr.message, { status: 500 });
    if (!isAdmin) throw new Response("Forbidden", { status: 403 });

    const { data: created, error } = await supabaseAdmin.auth.admin.createUser({
      email: data.email,
      password: data.password,
      email_confirm: true,
      user_metadata: { full_name: data.fullName, created_by_admin: true },
    });
    if (error) throw new Response(error.message, { status: 400 });

    const newUserId = created.user?.id;
    if (!newUserId) throw new Response("Falha ao criar usuário", { status: 500 });

    // Defensive: ensure profile + coach role even if trigger is missing/failed
    const { error: profErr } = await supabaseAdmin
      .from("profiles")
      .upsert({ id: newUserId, full_name: data.fullName }, { onConflict: "id" });
    if (profErr) throw new Response(`Perfil: ${profErr.message}`, { status: 500 });

    const { error: roleErr2 } = await supabaseAdmin
      .from("user_roles")
      .upsert({ user_id: newUserId, role: "coach" }, { onConflict: "user_id,role" });
    if (roleErr2) throw new Response(`Papel: ${roleErr2.message}`, { status: 500 });

    // create_coach_with_company é SECURITY DEFINER e checa
    // has_role(auth.uid(), 'admin') internamente — precisa rodar pela sessão
    // do próprio admin (context.supabase), não pelo service role, senão
    // auth.uid() seria NULL dentro da função. A criação do usuário via Admin
    // Auth acima não pode fazer parte da mesma transação desta RPC (são
    // sistemas diferentes: GoTrue vs. Postgres) — por isso, se a RPC falhar
    // aqui, o usuário de auth já criado é removido (compensação), para nunca
    // deixar um treinador utilizável sem empresa.
    const { error: companyErr } = await context.supabase.rpc("create_coach_with_company", {
      _user_id: newUserId,
      _company_name: data.fullName,
      _plan: data.plan,
      _billing_cycle: data.billingCycle,
    });
    if (companyErr) {
      const { error: deleteErr } = await supabaseAdmin.auth.admin.deleteUser(newUserId);
      if (deleteErr) {
        throw new Response(
          `Falha ao criar a empresa do treinador (${companyErr.message}) e a remoção automática do ` +
            `usuário também falhou (${deleteErr.message}). Usuário órfão criado com id ${newUserId} — ` +
            `requer limpeza manual imediata.`,
          { status: 500 },
        );
      }
      throw new Response(
        `Falha ao criar a empresa do treinador: ${companyErr.message}. O usuário criado foi removido automaticamente.`,
        { status: 500 },
      );
    }

    await supabaseAdmin.from("admin_audit_log").insert({
      event_type: "coach_created_manual",
      target_email: data.email,
      target_user_id: created.user?.id,
      actor_id: userId,
      metadata: { full_name: data.fullName, plan: data.plan, billing_cycle: data.billingCycle },
    });

    return { id: created.user?.id };
  });

const updateSchema = z.object({
  userId: z.string().uuid(),
  fullName: z.string().trim().min(2).max(100),
  email: z.string().trim().toLowerCase().email().max(255),
  password: z.string().min(8).max(72).optional(),
});

export const updateCoachAccount = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => updateSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { userId } = context;

    const { data: isAdmin, error: roleErr } = await supabaseAdmin.rpc("has_role", {
      _user_id: userId,
      _role: "admin",
    });
    if (roleErr) throw new Response(roleErr.message, { status: 500 });
    if (!isAdmin) throw new Response("Forbidden", { status: 403 });

    const { error: authErr } = await supabaseAdmin.auth.admin.updateUserById(data.userId, {
      email: data.email,
      ...(data.password ? { password: data.password } : {}),
      email_confirm: true,
      user_metadata: { full_name: data.fullName },
    });
    if (authErr) throw new Response(authErr.message, { status: 400 });

    const { error: profErr } = await supabaseAdmin
      .from("profiles")
      .update({ full_name: data.fullName })
      .eq("id", data.userId);
    if (profErr) throw new Response(`Perfil: ${profErr.message}`, { status: 500 });

    const { error: roleErr2 } = await supabaseAdmin
      .from("user_roles")
      .upsert({ user_id: data.userId, role: "coach" }, { onConflict: "user_id,role" });
    if (roleErr2) throw new Response(`Papel: ${roleErr2.message}`, { status: 500 });

    await supabaseAdmin.from("admin_audit_log").insert({
      event_type: "coach_updated_manual",
      target_email: data.email,
      target_user_id: data.userId,
      actor_id: userId,
      metadata: { full_name: data.fullName },
    });

    return { ok: true as const };
  });

const removeRoleSchema = z.object({ userId: z.string().uuid() });

export const removeCoachRole = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => removeRoleSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { userId } = context;

    const { data: isAdmin, error: roleErr } = await supabaseAdmin.rpc("has_role", {
      _user_id: userId,
      _role: "admin",
    });
    if (roleErr) throw new Response(roleErr.message, { status: 500 });
    if (!isAdmin) throw new Response("Forbidden", { status: 403 });

    if (data.userId === userId) {
      throw new Response("Você não pode remover seu próprio acesso.", { status: 400 });
    }

    const { data: target } = await supabaseAdmin.auth.admin.getUserById(data.userId);
    const targetEmail = target?.user?.email ?? null;

    const { error: delErr } = await supabaseAdmin
      .from("user_roles")
      .delete()
      .eq("user_id", data.userId)
      .eq("role", "coach");
    if (delErr) throw new Response(delErr.message, { status: 500 });

    await supabaseAdmin.from("admin_audit_log").insert({
      event_type: "coach_role_removed",
      target_email: targetEmail,
      target_user_id: data.userId,
      actor_id: userId,
      metadata: {},
    });

    return { ok: true as const };
  });

// ── approveCoachApplication ───────────────────────────────────────────────────
// Substitui a chamada direta de admin.treinadores.tsx a
// supabase.rpc("approve_coach_application"). O fluxo passou a ser
// orquestrado por provisionCoach (src/lib/coach-provisioning.ts): Postgres
// primeiro — provision_approved_coach_database (RPC transacional que
// concede a role, aprova a candidatura E garante empresa/plano/validade em
// uma única transação) — e só depois a Admin API confirma o e-mail.
// approve_coach_application (a RPC antiga) não é mais chamada por este
// fluxo, mas continua existindo (ver comentário nela mesma).
//
// companyName/plan/billingCycle são obrigatórios aqui porque a primeira
// aprovação de uma candidatura sempre precisa criar a empresa do
// treinador — nunca há uma empresa pré-existente neste ponto. Uma
// reexecução desta mesma chamada (ex.: depois de uma falha parcial) é seg
// ura mesmo reenviando os mesmos valores: se a empresa já foi criada na
// tentativa anterior, a RPC de banco os ignora e mantém a empresa
// existente intacta.
const approveApplicationSchema = z.object({
  applicationId: z.string().uuid(),
  companyName: z.string().trim().min(2).max(120),
  plan: z.enum(COMPANY_PLAN_VALUES),
  billingCycle: z.enum(BILLING_CYCLE_VALUES),
});

export const approveCoachApplication = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => approveApplicationSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { userId } = context;

    const { data: isAdmin, error: roleErr } = await supabaseAdmin.rpc("has_role", {
      _user_id: userId,
      _role: "admin",
    });
    if (roleErr) throw new Response(roleErr.message, { status: 500 });
    if (!isAdmin) throw new Response("Forbidden", { status: 403 });

    try {
      const result = await provisionCoach({
        sessionClient: context.supabase,
        actorId: userId,
        operation: "approval",
        input: {
          applicationId: data.applicationId,
          companyName: data.companyName,
          plan: data.plan,
          billingCycle: data.billingCycle,
        },
      });
      return {
        ok: true as const,
        companyId: result.companyId,
        accessStatus: result.accessStatus,
        outcome: result.outcome,
      };
    } catch (err) {
      if (err instanceof ProvisioningError) {
        throw new Response(err.message, { status: 400 });
      }
      throw new Response(err instanceof Error ? err.message : "Erro desconhecido ao provisionar treinador.", { status: 500 });
    }
  });

// ── reprovisionCoach ───────────────────────────────────────────────────────
// Caminho de reparo: reexecuta o mesmo orquestrador de provisionCoach por
// userId (sem depender de application_id), para um coach que já existe
// mas ficou incompleto (ex.: falha de Auth depois do banco ter commitado,
// ou qualquer achado reportado pelo diagnóstico de
// audit_coach_provisioning_db). companyName/plan/billingCycle são
// opcionais aqui: só são necessários se o coach ainda não tiver nenhuma
// empresa — se já tiver, são ignorados pela RPC de banco.
const reprovisionSchema = z.object({
  userId: z.string().uuid(),
  companyName: z.string().trim().min(2).max(120).optional(),
  plan: z.enum(COMPANY_PLAN_VALUES).optional(),
  billingCycle: z.enum(BILLING_CYCLE_VALUES).optional(),
});

export const reprovisionCoach = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => reprovisionSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { userId } = context;

    const { data: isAdmin, error: roleErr } = await supabaseAdmin.rpc("has_role", {
      _user_id: userId,
      _role: "admin",
    });
    if (roleErr) throw new Response(roleErr.message, { status: 500 });
    if (!isAdmin) throw new Response("Forbidden", { status: 403 });

    try {
      const result = await provisionCoach({
        sessionClient: context.supabase,
        actorId: userId,
        operation: "repair",
        input: {
          userId: data.userId,
          companyName: data.companyName,
          plan: data.plan,
          billingCycle: data.billingCycle,
        },
      });
      return {
        ok: true as const,
        companyId: result.companyId,
        accessStatus: result.accessStatus,
        outcome: result.outcome,
      };
    } catch (err) {
      if (err instanceof ProvisioningError) {
        throw new Response(err.message, { status: 400 });
      }
      throw new Response(err instanceof Error ? err.message : "Erro desconhecido ao reprovisionar treinador.", { status: 500 });
    }
  });
