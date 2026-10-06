import { supabaseAdmin } from "@/integrations/supabase/client.server";

// Única implementação de "confirmar e-mail via Supabase Admin Auth API,
// sem UPDATE direto em auth.users" — compartilhada por confirmUserEmail
// (admin-users.functions.ts, ação manual na tela de Usuários) e por
// coach-provisioning.ts (fluxo de aprovação/reparo de treinador). Antes
// desta extração a mesma sequência (getUserById -> checar
// email_confirmed_at -> updateUserById) estava duplicada em dois lugares.
//
// Nunca "desconfirma" um e-mail e nunca faz nenhuma tentativa de rollback
// desta operação — confirmar e-mail é monotônico e sempre seguro de manter,
// mesmo que um passo posterior do chamador falhe.
export interface EmailConfirmationOutcome {
  email: string | null;
  wasAlreadyConfirmed: boolean;
}

export async function confirmUserEmailIfNeeded(targetUserId: string): Promise<EmailConfirmationOutcome> {
  const { data: target, error: getErr } = await supabaseAdmin.auth.admin.getUserById(targetUserId);
  if (getErr || !target?.user) {
    throw new Error(`Usuário de autenticação não encontrado (${targetUserId}).`);
  }

  if (target.user.email_confirmed_at) {
    return { email: target.user.email ?? null, wasAlreadyConfirmed: true };
  }

  const { error: updErr } = await supabaseAdmin.auth.admin.updateUserById(targetUserId, {
    email_confirm: true,
  });
  if (updErr) {
    throw new Error(updErr.message);
  }

  return { email: target.user.email ?? null, wasAlreadyConfirmed: false };
}
