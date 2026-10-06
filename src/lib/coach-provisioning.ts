import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database } from "@/integrations/supabase/types";
import type { CompanyPlan } from "@/lib/company-plan";
import type { BillingCycle } from "@/lib/company-validity";
import { confirmUserEmailIfNeeded } from "@/lib/user-email-confirmation";
import { sanitizeError } from "@/lib/sanitize-error";

// ── provisionCoach ──────────────────────────────────────────────────────────
// Orquestrador único do fluxo "garantir que um treinador aprovado fica
// 100% utilizável" — usado tanto pela aprovação de coach_applications
// quanto pelo reparo manual de um coach já existente (mesmo código, dois
// pontos de entrada finos em admin-coaches.functions.ts). Substitui a
// combinação anterior de chamar approve_coach_application e
// create_coach_with_company separadamente pelo TS.
//
// Ordem deliberada: Postgres primeiro, Auth API depois. Motivo: são dois
// sistemas sem transação distribuída entre eles, então algum estado
// parcial sempre pode sobrar em caso de falha no meio do caminho — a
// pergunta é só qual dos dois é mais seguro deixar pendurado.
//   - RPC falha -> nada foi commitado no banco, Auth nunca foi chamado.
//     Retry limpo.
//   - RPC commita, Auth falha -> banco 100% consistente (role, empresa,
//     candidatura aprovada), só falta confirmar e-mail. O coach NÃO
//     consegue logar enquanto isso não for resolvido — um estado inerte e
//     seguro, nunca expõe uma sessão autenticada sem role/empresa.
// A ordem inversa (Auth primeiro) deixaria, no pior caso, um usuário capaz
// de logar sem role nem empresa nenhuma, caindo dentro da área
// autenticada sem contexto — pior estado de falha.
//
// Nunca tenta desfazer a confirmação de e-mail: é monotônica e sempre
// segura de manter, mesmo que o passo seguinte (validação final) falhe.
export interface ProvisionCoachInput {
  applicationId?: string;
  userId?: string;
  companyName?: string;
  plan?: CompanyPlan;
  billingCycle?: BillingCycle;
}

export type ProvisioningStep = "input_validation" | "database" | "auth_email_confirm" | "final_validation";

export interface ProvisioningErrorDetail {
  step: ProvisioningStep;
  code?: string;
  /** true somente quando a etapa de banco já commitou antes desta etapa falhar. */
  databaseAlreadyProvisioned: boolean;
  userId?: string;
  applicationId?: string | null;
  companyId?: string | null;
}

export class ProvisioningError extends Error {
  readonly detail: ProvisioningErrorDetail;
  constructor(message: string, detail: ProvisioningErrorDetail) {
    super(message);
    this.name = "ProvisioningError";
    this.detail = detail;
  }
}

export interface ProvisionCoachOutcome {
  profileCreated: boolean;
  roleGranted: boolean;
  applicationApproved: boolean;
  companyCreated: boolean;
  emailWasAlreadyConfirmed: boolean;
}

export interface ProvisionCoachResult {
  ok: true;
  userId: string;
  applicationId: string | null;
  companyId: string;
  provisioningStatus: "healthy";
  accessStatus: "active" | "expired";
  outcome: ProvisionCoachOutcome;
}

type CoachDbClient = SupabaseClient<Database>;

interface ProvisionCoachParams {
  /** Cliente vinculado à sessão do admin autenticado (context.supabase) — obrigatório para que auth.uid() resolva dentro das RPCs SECURITY DEFINER. */
  sessionClient: CoachDbClient;
  actorId: string;
  input: ProvisionCoachInput;
  /** "approval" quando disparado pela aprovação de uma candidatura; "repair" quando disparado manualmente para um coach já existente. */
  operation: "approval" | "repair";
}

async function writeAuditLog(params: {
  operation: "approval" | "repair";
  status: "success" | "failed";
  step: ProvisioningStep | "completed";
  userId?: string;
  applicationId?: string | null;
  companyId?: string | null;
  actorId: string;
  actorEmail?: string | null;
  error?: unknown;
}) {
  const errorInfo = params.error ? sanitizeError(params.error) : undefined;
  await supabaseAdmin.from("admin_audit_log").insert({
    event_type: "coach_provisioning_attempt",
    target_email: params.actorEmail ?? null,
    target_user_id: params.userId ?? null,
    actor_id: params.actorId,
    metadata: {
      operation: params.operation,
      status: params.status,
      step: params.step,
      user_id: params.userId ?? null,
      application_id: params.applicationId ?? null,
      company_id: params.companyId ?? null,
      ...(errorInfo ? { error_code: errorInfo.code ?? null, error_message: errorInfo.message } : {}),
    },
  });
}

export async function provisionCoach(params: ProvisionCoachParams): Promise<ProvisionCoachResult> {
  const { sessionClient, actorId, input, operation } = params;

  if (!input.applicationId && !input.userId) {
    throw new ProvisioningError("Informe application_id ou user_id.", {
      step: "input_validation",
      databaseAlreadyProvisioned: false,
    });
  }

  // ── 1) RPC transacional de banco ──────────────────────────────────────
  let dbResult: {
    user_id: string;
    application_id: string | null;
    company_id: string;
    profile_created: boolean;
    role_granted: boolean;
    application_approved: boolean;
    company_created: boolean;
  };
  try {
    const { data, error } = await sessionClient
      .rpc("provision_approved_coach_database", {
        _application_id: input.applicationId ?? undefined,
        _user_id: input.userId ?? undefined,
        _company_name: input.companyName ?? undefined,
        _plan: input.plan ?? undefined,
        _billing_cycle: input.billingCycle ?? undefined,
      })
      .single();
    if (error) throw error;
    if (!data) throw new Error("provision_approved_coach_database não retornou resultado.");
    dbResult = data;
  } catch (err) {
    await writeAuditLog({
      operation,
      status: "failed",
      step: "database",
      userId: input.userId,
      applicationId: input.applicationId ?? null,
      actorId,
      error: err,
    });
    const code = (err as { code?: string } | undefined)?.code;
    throw new ProvisioningError(
      `Falha ao provisionar o treinador no banco: ${err instanceof Error ? err.message : String(err)}`,
      { step: "database", code, databaseAlreadyProvisioned: false, userId: input.userId, applicationId: input.applicationId ?? null },
    );
  }

  const { user_id: userId, application_id: applicationId, company_id: companyId } = dbResult;

  // ── 2) Supabase Admin Auth API — só depois do banco ter commitado ──────
  let emailWasAlreadyConfirmed = false;
  try {
    const outcome = await confirmUserEmailIfNeeded(userId);
    emailWasAlreadyConfirmed = outcome.wasAlreadyConfirmed;
  } catch (err) {
    await writeAuditLog({
      operation,
      status: "failed",
      step: "auth_email_confirm",
      userId,
      applicationId,
      companyId,
      actorId,
      error: err,
    });
    throw new ProvisioningError(
      `Banco de dados provisionado com sucesso (empresa ${companyId}), mas falha ao confirmar e-mail via Supabase Auth: ` +
        `${err instanceof Error ? err.message : String(err)}. Nenhuma ação adicional é necessária no banco — ` +
        `execute a aprovação/reparo novamente para concluir apenas a confirmação de e-mail (a reexecução não duplica nada).`,
      { step: "auth_email_confirm", databaseAlreadyProvisioned: true, userId, applicationId, companyId },
    );
  }

  // ── 3) Validação final: banco (RPC read-only) + e-mail (Auth API), ─────
  // combinados. Nunca retorna sucesso sem os dois lados confirmados.
  let findings: { finding_code: string; detail: unknown }[] = [];
  let accessStatus: "active" | "expired" = "active";
  try {
    const [{ data: findingsData, error: findingsErr }, { data: authUser, error: authErr }, { data: accessActive, error: accessErr }] =
      await Promise.all([
        sessionClient.rpc("check_coach_provisioning_db", { _user_id: userId }),
        supabaseAdmin.auth.admin.getUserById(userId),
        sessionClient.rpc("company_access_active", { _company_id: companyId }),
      ]);
    if (findingsErr) throw findingsErr;
    if (authErr || !authUser?.user) throw new Error(authErr?.message ?? "Usuário de autenticação não encontrado na validação final.");
    if (accessErr) throw accessErr;

    findings = findingsData ?? [];
    if (!authUser.user.email_confirmed_at) {
      findings = [...findings, { finding_code: "email_not_confirmed", detail: {} }];
    }
    accessStatus = accessActive ? "active" : "expired";
  } catch (err) {
    await writeAuditLog({
      operation,
      status: "failed",
      step: "final_validation",
      userId,
      applicationId,
      companyId,
      actorId,
      error: err,
    });
    throw new ProvisioningError(
      `Provisionamento não pôde ser validado ao final: ${err instanceof Error ? err.message : String(err)}`,
      { step: "final_validation", databaseAlreadyProvisioned: true, userId, applicationId, companyId },
    );
  }

  if (findings.length > 0) {
    await writeAuditLog({
      operation,
      status: "failed",
      step: "final_validation",
      userId,
      applicationId,
      companyId,
      actorId,
      error: new Error(`Achados: ${findings.map((f) => f.finding_code).join(", ")}`),
    });
    throw new ProvisioningError(
      `Provisionamento incompleto após todas as etapas — achados: ${findings.map((f) => f.finding_code).join(", ")}.`,
      { step: "final_validation", databaseAlreadyProvisioned: true, userId, applicationId, companyId },
    );
  }

  await writeAuditLog({
    operation,
    status: "success",
    step: "completed",
    userId,
    applicationId,
    companyId,
    actorId,
  });

  return {
    ok: true,
    userId,
    applicationId,
    companyId,
    provisioningStatus: "healthy",
    accessStatus,
    outcome: {
      profileCreated: dbResult.profile_created,
      roleGranted: dbResult.role_granted,
      applicationApproved: dbResult.application_approved,
      companyCreated: dbResult.company_created,
      emailWasAlreadyConfirmed,
    },
  };
}
