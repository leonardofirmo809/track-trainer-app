import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

// Diagnóstico somente-leitura de provisionamento de treinadores, para a
// tela Administração → Auditoria. Chama audit_coach_provisioning_db()
// (Postgres, achados estruturais) e cruza com o estado de e-mail via Admin
// Auth API — a mesma composição "achados de banco + e-mail" feita pela
// validação final de provisionCoach (src/lib/coach-provisioning.ts), aqui
// aplicada a TODOS os treinadores de uma vez, não a um só. Nunca corrige
// nada — só relata.
type JsonScalar = string | number | boolean | null;

export interface CoachProvisioningFinding {
  userId: string;
  email: string | null;
  fullName: string | null;
  findingCode: string;
  detail: Record<string, JsonScalar>;
}

export const auditCoachProvisioning = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<CoachProvisioningFinding[]> => {
    const { userId } = context;

    const { data: isAdmin, error: roleErr } = await supabaseAdmin.rpc("has_role", {
      _user_id: userId,
      _role: "admin",
    });
    if (roleErr) throw new Response(roleErr.message, { status: 500 });
    if (!isAdmin) throw new Response("Forbidden", { status: 403 });

    const { data: dbFindings, error: findingsErr } = await context.supabase.rpc("audit_coach_provisioning_db");
    if (findingsErr) throw new Response(findingsErr.message, { status: 500 });

    const affectedUserIds = Array.from(new Set((dbFindings ?? []).map((f) => f.user_id)));

    // E-mail não confirmado é achado só possível de detectar via Admin API
    // (check_coach_provisioning_db nunca consulta auth.users — ver
    // comentário na migration). Cobre TODOS os candidatos elegíveis (role
    // coach OU candidatura), não só quem já tem achado de banco.
    const { data: coachRoles } = await supabaseAdmin.from("user_roles").select("user_id").eq("role", "coach");
    const { data: applications } = await supabaseAdmin.from("coach_applications").select("user_id");
    const emailCandidates = Array.from(
      new Set([...(coachRoles ?? []).map((r) => r.user_id), ...(applications ?? []).map((a) => a.user_id)]),
    );

    const emailFindings: { user_id: string; finding_code: string; detail: Record<string, JsonScalar> }[] = [];
    // listUsers pagina 1000 por vez — mesmo padrão de listAdminUsers/
    // check-and-confirm-email.mjs. Times pequenos/médios de treinadores
    // cabem numa página; se crescer muito, paginar aqui também.
    const { data: authData } = await supabaseAdmin.auth.admin.listUsers({ perPage: 1000 });
    const emailConfirmedMap = new Map((authData?.users ?? []).map((u) => [u.id, Boolean(u.email_confirmed_at)]));
    for (const uid of emailCandidates) {
      if (emailConfirmedMap.get(uid) === false) {
        emailFindings.push({ user_id: uid, finding_code: "email_not_confirmed", detail: {} });
      }
    }

    const allFindings = [...(dbFindings ?? []), ...emailFindings];
    const allUserIds = Array.from(new Set([...affectedUserIds, ...emailFindings.map((f) => f.user_id)]));

    const { data: profiles } = await supabaseAdmin.from("profiles").select("id, full_name").in("id", allUserIds.length ? allUserIds : ["00000000-0000-0000-0000-000000000000"]);
    const nameMap = new Map((profiles ?? []).map((p) => [p.id, p.full_name]));

    return allFindings.map((f) => ({
      userId: f.user_id,
      email: authData?.users.find((u) => u.id === f.user_id)?.email ?? null,
      fullName: nameMap.get(f.user_id) ?? null,
      findingCode: f.finding_code,
      detail: (f.detail as Record<string, JsonScalar> | null) ?? {},
    }));
  });
