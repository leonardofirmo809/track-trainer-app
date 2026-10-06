import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { confirmUserEmailIfNeeded } from "@/lib/user-email-confirmation";

export const listAdminUsers = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { userId } = context;

    const { data: isAdmin } = await supabaseAdmin.rpc("has_role", { _user_id: userId, _role: "admin" });
    if (!isAdmin) throw new Response("Forbidden", { status: 403 });

    // Empresa atual de cada usuário é resolvida aqui, em duas consultas em
    // lote (não uma por usuário): treinador (isCoach, mesmo se também
    // runner) via company_members; corredor puro via students.company_id
    // (só linhas de autoatendimento, onde user_id aponta para o próprio
    // usuário). Mesmo critério de getUserCompanyContext em
    // admin-user-company.functions.ts, só que para a listagem inteira de
    // uma vez.
    const [
      { data: authData, error: usersErr },
      { data: profiles, error: profErr },
      { data: roles, error: rolesErr },
      { data: memberships, error: membershipsErr },
      { data: runnerStudents, error: studentsErr },
    ] = await Promise.all([
      supabaseAdmin.auth.admin.listUsers({ perPage: 1000 }),
      supabaseAdmin.from("profiles").select("id, full_name"),
      supabaseAdmin.from("user_roles").select("user_id, role"),
      supabaseAdmin.from("company_members").select("user_id, company_id, companies(name)"),
      supabaseAdmin.from("students").select("user_id, company_id, companies(name)").not("user_id", "is", null),
    ]);

    if (usersErr) throw new Response(usersErr.message, { status: 500 });
    if (profErr) throw new Response(profErr.message, { status: 500 });
    if (rolesErr) throw new Response(rolesErr.message, { status: 500 });
    if (membershipsErr) throw new Response(membershipsErr.message, { status: 500 });
    if (studentsErr) throw new Response(studentsErr.message, { status: 500 });

    const profileMap = Object.fromEntries((profiles ?? []).map((p) => [p.id, p.full_name]));
    const rolesMap: Record<string, string[]> = {};
    for (const r of roles ?? []) {
      if (!rolesMap[r.user_id]) rolesMap[r.user_id] = [];
      rolesMap[r.user_id].push(r.role);
    }

    // Se por algum motivo real houver mais de um vínculo (não deveria, mas
    // nada no schema impede), fica o primeiro encontrado — mesma convenção
    // de listTransferableCoaches.
    const membershipMap = new Map<string, { companyId: string; companyName: string | null }>();
    for (const m of memberships ?? []) {
      if (!membershipMap.has(m.user_id)) {
        membershipMap.set(m.user_id, { companyId: m.company_id, companyName: m.companies?.name ?? null });
      }
    }
    const runnerStudentMap = new Map<string, { companyId: string | null; companyName: string | null }>();
    for (const s of runnerStudents ?? []) {
      if (s.user_id && !runnerStudentMap.has(s.user_id)) {
        runnerStudentMap.set(s.user_id, { companyId: s.company_id, companyName: s.companies?.name ?? null });
      }
    }

    return (authData?.users ?? []).map((u) => {
      const userRoles = rolesMap[u.id] ?? [];
      const isCoach = userRoles.includes("coach");
      const isRunner = userRoles.includes("runner");

      // coach (mesmo coach+runner) sempre resolve via company_members;
      // corredor puro resolve via students.company_id.
      let companyId: string | null = null;
      let companyName: string | null = null;
      if (isCoach) {
        const m = membershipMap.get(u.id);
        companyId = m?.companyId ?? null;
        companyName = m?.companyName ?? null;
      } else if (isRunner) {
        const s = runnerStudentMap.get(u.id);
        companyId = s?.companyId ?? null;
        companyName = s?.companyName ?? null;
      }

      return {
        id: u.id,
        email: u.email ?? "",
        full_name: profileMap[u.id] ?? null,
        roles: userRoles,
        created_at: u.created_at,
        companyId,
        companyName,
        hasCompany: companyId !== null,
        emailConfirmed: Boolean(u.email_confirmed_at),
      };
    });
  });

// ── confirmUserEmail ──────────────────────────────────────────────────────────
// Marca o e-mail de um usuário como confirmado via Admin API do Supabase Auth
// (GoTrue), sem tocar em auth.users por SQL direto. Uso: destravar login de
// quem fez autocadastro (cadastro-corredor/cadastro-treinador) e nunca recebeu
// ou clicou no e-mail de confirmação (ver docs/supabase-auth-emails.md sobre
// falhas silenciosas do SMTP padrão do Supabase). Não mexe em senha, id,
// students, company_members ou qualquer outro vínculo do usuário.
export const confirmUserEmail = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ targetUserId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { userId } = context;

    const { data: isAdmin, error: roleErr } = await supabaseAdmin.rpc("has_role", {
      _user_id: userId,
      _role: "admin",
    });
    if (roleErr) throw new Response(roleErr.message, { status: 500 });
    if (!isAdmin) throw new Response("Forbidden", { status: 403 });

    let outcome;
    try {
      outcome = await confirmUserEmailIfNeeded(data.targetUserId);
    } catch (err) {
      throw new Response(err instanceof Error ? err.message : "Usuário não encontrado.", { status: 400 });
    }
    if (outcome.wasAlreadyConfirmed) {
      return { ok: true as const, alreadyConfirmed: true, email: outcome.email };
    }

    await supabaseAdmin.from("admin_audit_log").insert({
      event_type: "user_email_confirmed_manual",
      target_email: outcome.email,
      target_user_id: data.targetUserId,
      actor_id: userId,
      metadata: { via: "admin_usuarios" },
    });

    return { ok: true as const, alreadyConfirmed: false, email: outcome.email };
  });

const updateRolesSchema = z.object({
  targetUserId: z.string().uuid(),
  role: z.enum(["admin", "coach", "runner"]),
  action: z.enum(["add", "remove"]),
});

export const updateUserRoles = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => updateRolesSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { userId } = context;

    const { data: isAdmin } = await supabaseAdmin.rpc("has_role", { _user_id: userId, _role: "admin" });
    if (!isAdmin) throw new Response("Forbidden", { status: 403 });

    if (data.action === "remove" && data.role === "admin") {
      if (data.targetUserId === userId) {
        throw new Response("Você não pode remover seu próprio acesso de administrador.", { status: 400 });
      }
      const { count } = await supabaseAdmin
        .from("user_roles")
        .select("*", { count: "exact", head: true })
        .eq("role", "admin");
      if ((count ?? 0) <= 1) {
        throw new Response("O sistema precisa ter ao menos um administrador.", { status: 400 });
      }
    }

    const { data: target } = await supabaseAdmin.auth.admin.getUserById(data.targetUserId);
    const targetEmail = target?.user?.email ?? null;

    if (data.action === "add") {
      const { error } = await supabaseAdmin
        .from("user_roles")
        .upsert({ user_id: data.targetUserId, role: data.role }, { onConflict: "user_id,role" });
      if (error) throw new Response(error.message, { status: 500 });
    } else {
      const { error } = await supabaseAdmin
        .from("user_roles")
        .delete()
        .eq("user_id", data.targetUserId)
        .eq("role", data.role);
      if (error) throw new Response(error.message, { status: 500 });
    }

    const auditEvent = `${data.role}_${data.action === "add" ? "added" : "removed"}` as
      | "admin_added" | "admin_removed"
      | "coach_added" | "coach_removed"
      | "runner_added" | "runner_removed";

    await supabaseAdmin.from("admin_audit_log").insert({
      event_type: auditEvent,
      target_email: targetEmail,
      target_user_id: data.targetUserId,
      actor_id: userId,
      metadata: { via: "admin_usuarios" },
    });

    return { ok: true as const };
  });
