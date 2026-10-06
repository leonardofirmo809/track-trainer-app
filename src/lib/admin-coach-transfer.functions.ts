import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

async function assertGlobalAdmin(userId: string) {
  const { data: isAdmin } = await supabaseAdmin.rpc("has_role", { _user_id: userId, _role: "admin" });
  if (!isAdmin) throw new Response("Forbidden", { status: 403 });
}

// ── listTransferableCoaches ─────────────────────────────────────────────────
//
// Todo usuário com app_role='coach' que NÃO também tenha app_role='admin' —
// mesmo critério de exclusão do backfill (backfill_coach_companies): um
// admin global com papel coach continua sendo admin, nunca aparece aqui
// como treinador transferível. Corredores (role='runner' sem 'coach') nunca
// aparecem. Inclui a empresa atual (se existir) para a UI mostrar "Empresa
// atual" sem uma segunda chamada por treinador.

export const listTransferableCoaches = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertGlobalAdmin(context.userId);

    const [{ data: authData }, { data: profiles }, { data: coachRoles }, { data: adminRoles }, { data: memberships }, { data: companies }] =
      await Promise.all([
        supabaseAdmin.auth.admin.listUsers({ perPage: 1000 }),
        supabaseAdmin.from("profiles").select("id, full_name"),
        supabaseAdmin.from("user_roles").select("user_id").eq("role", "coach"),
        supabaseAdmin.from("user_roles").select("user_id").eq("role", "admin"),
        supabaseAdmin.from("company_members").select("user_id, company_id, role"),
        supabaseAdmin.from("companies").select("id, name"),
      ]);

    const adminIds = new Set((adminRoles ?? []).map((r) => r.user_id));
    const coachIds = [...new Set((coachRoles ?? []).map((r) => r.user_id))].filter((id) => !adminIds.has(id));

    const emailMap = Object.fromEntries((authData?.users ?? []).map((u) => [u.id, u.email ?? ""]));
    const nameMap = Object.fromEntries((profiles ?? []).map((p) => [p.id, p.full_name]));
    const companyNameMap = Object.fromEntries((companies ?? []).map((c) => [c.id, c.name]));
    // Um usuário só deveria ter no máximo um vínculo (a RPC de transferência
    // garante isso daqui em diante), mas alguns caminhos antigos (ex.:
    // "Adicionar membro" na aba Membros) nunca impediram duplicidade — por
    // segurança, se houver mais de um, mostra o vínculo mais recente.
    const membershipMap = new Map<string, { company_id: string; role: string }>();
    for (const m of memberships ?? []) {
      if (!membershipMap.has(m.user_id)) membershipMap.set(m.user_id, m);
    }

    return coachIds
      .map((id) => {
        const membership = membershipMap.get(id);
        return {
          userId: id,
          fullName: nameMap[id] ?? null,
          email: emailMap[id] ?? "",
          currentCompanyId: membership?.company_id ?? null,
          currentCompanyName: membership ? (companyNameMap[membership.company_id] ?? null) : null,
          currentCompanyRole: (membership?.role ?? null) as "owner" | "admin" | "coach" | null,
        };
      })
      .sort((a, b) => (a.fullName ?? a.email).localeCompare(b.fullName ?? b.email));
  });

// ── listCoachStudents ────────────────────────────────────────────────────────

const coachIdSchema = z.object({ coachUserId: z.string().uuid() });

export const listCoachStudents = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => coachIdSchema.parse(input))
  .handler(async ({ data, context }) => {
    await assertGlobalAdmin(context.userId);

    const { data: rows, error } = await supabaseAdmin
      .from("students")
      .select("id, full_name, company_id")
      .eq("coach_id", data.coachUserId)
      .order("full_name", { ascending: true });

    if (error) throw new Response(error.message, { status: 500 });
    return rows ?? [];
  });

// ── transferCoachToCompany ───────────────────────────────────────────────────
//
// transfer_coach_to_company é SECURITY DEFINER e checa has_role(auth.uid(),
// 'admin') internamente — precisa rodar pela sessão do próprio admin
// (context.supabase), não pelo service role, senão auth.uid() seria NULL
// dentro da função. assertGlobalAdmin acima é um pré-check rápido; a RPC é
// a autoridade real e independente — revalida tudo (treinador, empresa de
// destino, cada student_id) direto no banco, nunca confiando no que o
// client mandou.

const transferSchema = z.object({
  coachUserId: z.string().uuid(),
  targetCompanyId: z.string().uuid(),
  role: z.enum(["owner", "admin", "coach"]),
  studentIds: z.array(z.string().uuid()).default([]),
});

export const transferCoachToCompany = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => transferSchema.parse(input))
  .handler(async ({ data, context }) => {
    await assertGlobalAdmin(context.userId);

    const { data: result, error } = await context.supabase
      .rpc("transfer_coach_to_company", {
        _coach_user_id: data.coachUserId,
        _target_company_id: data.targetCompanyId,
        _role: data.role,
        _student_ids: data.studentIds,
      })
      .single();

    if (error) throw new Response(error.message, { status: 400 });
    return result;
  });
