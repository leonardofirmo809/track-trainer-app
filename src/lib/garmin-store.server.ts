// Acesso às tabelas garmin_* com service_role. Recebe o cliente por parâmetro
// para ser verificado contra o Supabase local (scripts/verify-garmin-oauth.mjs).
import type { SupabaseClient } from "@supabase/supabase-js";
import type { GarminStore } from "./garmin-oauth.server.ts";
import { GARMIN_CONSENT_VERSION, type GarminPurpose } from "./garmin-consent.ts";

// As tabelas garmin_* ainda não estão nos tipos gerados do Supabase.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, any, any>;

// Só o código do erro: a mensagem do Postgres pode repetir valores da linha.
function check(step: string, error: { code?: string } | null) {
  if (error) throw new Error(`Garmin: banco falhou em ${step} (${error.code ?? "sem código"}).`);
}

export function createGarminStore(db: Db): GarminStore {
  return {
    async saveState(row) {
      // Limpeza oportunista dos vencidos; falhar aqui não impede a conexão.
      await db.from("garmin_oauth_states").delete().lt("expires_at", new Date().toISOString());
      const { error } = await db.from("garmin_oauth_states").insert({
        state_hash: row.stateHash,
        browser_hash: row.browserHash,
        user_id: row.userId,
        code_verifier_enc: row.codeVerifierEnc,
      });
      check("saveState", error);
    },

    async consumeState(stateHash, browserHash) {
      const { data, error } = await db
        .from("garmin_oauth_states")
        .delete()
        .eq("state_hash", stateHash)
        .eq("browser_hash", browserHash)
        .gt("expires_at", new Date().toISOString())
        .select("user_id, code_verifier_enc")
        .maybeSingle();
      check("consumeState", error);
      return data ? { userId: data.user_id, codeVerifierEnc: data.code_verifier_enc } : null;
    },

    async saveConnection(row) {
      const { error } = await db.from("garmin_connections").upsert(
        {
          user_id: row.userId,
          garmin_user_id: row.garminUserId,
          status: "connected",
          access_token_enc: row.accessTokenEnc,
          refresh_token_enc: row.refreshTokenEnc,
          access_expires_at: row.accessExpiresAt,
          refresh_expires_at: row.refreshExpiresAt,
          permissions: row.permissions,
          refresh_lock_until: null,
          connected_at: new Date().toISOString(),
          disconnected_at: null,
        },
        { onConflict: "user_id" },
      );
      if (error?.code === "23505") return "in_use";
      check("saveConnection", error);
      return "saved";
    },
  };
}

/** Cada aceite vira um registro novo; o anterior é revogado, nunca apagado. */
export async function replaceGarminConsents(
  db: Db,
  input: { userId: string; purposes: readonly GarminPurpose[]; guardianName: string | null },
) {
  const now = new Date().toISOString();
  const { error: revokeError } = await db
    .from("garmin_consents")
    .update({ revoked_at: now })
    .eq("user_id", input.userId)
    .is("revoked_at", null);
  check("revogar consentimentos", revokeError);
  const { error } = await db.from("garmin_consents").insert(
    input.purposes.map((purpose) => ({
      user_id: input.userId,
      purpose,
      document_version: GARMIN_CONSENT_VERSION,
      granted_by: input.guardianName ? "guardian" : "athlete",
      guardian_name: input.guardianName,
      granted_at: now,
    })),
  );
  check("gravar consentimentos", error);
}
