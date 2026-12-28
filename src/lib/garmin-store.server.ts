// Acesso às tabelas garmin_* com service_role. Recebe o cliente por parâmetro
// para ser verificado contra o Supabase local (scripts/verify-garmin-oauth.mjs).
import type { SupabaseClient } from "@supabase/supabase-js";
import type { GarminSealedTokens, GarminStore } from "./garmin-oauth.server.ts";
import type { GarminLiveConnection, GarminSessionStore } from "./garmin-session.server.ts";
import type { GarminNotice, GarminReceived, GarminWebhookDeps } from "./garmin-webhook.server.ts";
import type { GarminSendStatus, GarminSendStore } from "./garmin-workout-send.server.ts";
import { GARMIN_CONSENT_VERSION, type GarminPurpose } from "./garmin-consent.ts";

// As tabelas garmin_* ainda não estão nos tipos gerados do Supabase.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, any, any>;

// Só o código do erro: a mensagem do Postgres pode repetir valores da linha.
function check(step: string, error: { code?: string } | null) {
  if (error) throw new Error(`Garmin: banco falhou em ${step} (${error.code ?? "sem código"}).`);
}

const LIVE_COLUMNS =
  "user_id, status, access_token_enc, refresh_token_enc, access_expires_at, refresh_expires_at, permissions, connected_at, disconnect_requested_at";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const toLive = (r: any): GarminLiveConnection => ({
  userId: r.user_id,
  status: r.status,
  accessTokenEnc: r.access_token_enc,
  refreshTokenEnc: r.refresh_token_enc,
  accessExpiresAt: r.access_expires_at,
  refreshExpiresAt: r.refresh_expires_at,
  permissions: r.permissions,
  connectedAt: r.connected_at,
  disconnectRequested: r.disconnect_requested_at !== null,
});

const tokenColumns = (t: GarminSealedTokens) => ({
  access_token_enc: t.accessTokenEnc,
  refresh_token_enc: t.refreshTokenEnc,
  access_expires_at: t.accessExpiresAt,
  refresh_expires_at: t.refreshExpiresAt,
  refresh_lock_until: null,
});

export function createGarminStore(db: Db): GarminStore & GarminSessionStore {
  const connections = () => db.from("garmin_connections");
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
          ...tokenColumns(row),
          permissions: row.permissions,
          connected_at: new Date().toISOString(),
          disconnected_at: null,
          disconnect_requested_at: null,
          disconnect_reason: null,
        },
        { onConflict: "user_id" },
      );
      if (error?.code === "23505") return "in_use";
      check("saveConnection", error);
      return "saved";
    },

    async disconnectedSince(userId, since) {
      const { data, error } = await connections()
        .select("user_id")
        .eq("user_id", userId)
        .eq("status", "disconnected")
        .gt("disconnected_at", since)
        .maybeSingle();
      check("disconnectedSince", error);
      return data !== null;
    },

    async getLive(userId) {
      const { data, error } = await connections()
        .select(LIVE_COLUMNS)
        .eq("user_id", userId)
        .neq("status", "disconnected")
        .maybeSingle();
      check("getLive", error);
      return data ? toLive(data) : null;
    },

    async findUserByGarminId(garminUserId) {
      const { data, error } = await connections()
        .select("user_id")
        .eq("garmin_user_id", garminUserId)
        .neq("status", "disconnected")
        .maybeSingle();
      check("findUserByGarminId", error);
      return data?.user_id ?? null;
    },

    async lockRefresh(userId, refreshTokenEnc, until) {
      const now = new Date().toISOString();
      const { data, error } = await connections()
        .update({ refresh_lock_until: until })
        .eq("user_id", userId)
        .eq("refresh_token_enc", refreshTokenEnc)
        .or(`refresh_lock_until.is.null,refresh_lock_until.lt.${now}`)
        .select("user_id");
      check("lockRefresh", error);
      return data?.length === 1;
    },

    async unlockRefresh(userId, refreshTokenEnc) {
      const { error } = await connections()
        .update({ refresh_lock_until: null })
        .eq("user_id", userId)
        .eq("refresh_token_enc", refreshTokenEnc);
      check("unlockRefresh", error);
    },

    async saveRefreshed(userId, previousRefreshEnc, tokens) {
      const { data, error } = await connections()
        .update(tokenColumns(tokens))
        .eq("user_id", userId)
        .eq("refresh_token_enc", previousRefreshEnc)
        .select("user_id");
      check("saveRefreshed", error);
      return data?.length === 1;
    },

    async savePermissions(userId, permissions) {
      const { error } = await connections()
        .update({ permissions, status: "connected" })
        .eq("user_id", userId)
        .neq("status", "disconnected")
        .is("disconnect_requested_at", null);
      check("savePermissions", error);
    },

    async suspend(userId) {
      const { error } = await connections()
        .update({ status: "suspended" })
        .eq("user_id", userId)
        .neq("status", "disconnected");
      check("suspend", error);
    },

    async requestDisconnect(userId) {
      const { data, error } = await db.rpc("garmin_request_disconnect", { _user: userId });
      check("requestDisconnect", error);
      return data === true;
    },

    async finishDisconnect(userId, reason, expectedRefreshEnc) {
      const { data, error } = await db.rpc("garmin_finish_disconnect", {
        _user: userId,
        _reason: reason,
        _expected_refresh: expectedRefreshEnc,
      });
      check("finishDisconnect", error);
      return data === true;
    },

    async hasConsent(userId, purpose) {
      const { data, error } = await db
        .from("garmin_consents")
        .select("id")
        .eq("user_id", userId)
        .eq("purpose", purpose)
        .is("revoked_at", null);
      check("hasConsent", error);
      return data?.length === 1;
    },

    async listForMaintenance(renewBefore, limit) {
      const { data, error } = await connections()
        .select(LIVE_COLUMNS)
        .neq("status", "disconnected")
        .or(`status.eq.suspended,refresh_expires_at.lt.${renewBefore}`)
        .order("updated_at", { ascending: true })
        .limit(limit);
      check("listForMaintenance", error);
      return (data ?? []).map(toLive);
    },

    // Falhar aqui não pode impedir uma revogação: avisa no log e segue.
    async audit(e) {
      const { error } = await db.from("garmin_audit_events").insert({
        user_id: e.userId,
        event: e.event,
        source: e.source,
        purpose: e.purpose ?? null,
        reason: e.reason ?? null,
        http_status: e.httpStatus ?? null,
        ...(e.step ? { step: e.step } : {}),
      });
      if (error) console.error(`[Garmin] auditoria de ${e.event} falhou (${error.code}).`);
    },
  };
}

/** Revoga uma finalidade e devolve quantas continuam ativas. */
export async function revokeGarminConsent(db: Db, userId: string, purpose: GarminPurpose) {
  const { error } = await db
    .from("garmin_consents")
    .update({ revoked_at: new Date().toISOString() })
    .eq("user_id", userId)
    .eq("purpose", purpose)
    .is("revoked_at", null);
  check("revokeConsent", error);
  const left = await db
    .from("garmin_consents")
    .select("id")
    .eq("user_id", userId)
    .is("revoked_at", null);
  check("contar consentimentos", left.error);
  return left.data?.length ?? 0;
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

export function createGarminSendStore(db: Db): GarminSendStore {
  return {
    async claim(s) {
      const { data, error } = await db
        .rpc("garmin_claim_send", {
          _user: s.userId,
          _date: s.date,
          _key: s.key,
          _hash: s.hash,
          _by: s.sentBy,
          _force: s.force,
        })
        .single();
      check("reservar envio", error);
      const row = data as {
        claimed: boolean;
        current_status: "sending" | "sent" | "unconfirmed" | "failed";
        previous_workout_id: number | null;
      };
      return {
        claimed: row.claimed,
        status: row.current_status,
        previousId: row.previous_workout_id,
      };
    },
    async finish(s, result) {
      const { error } = await db
        .from("garmin_workout_sends")
        .update({
          status: result.status,
          updated_at: new Date().toISOString(),
          ...(result.status === "sent" ? { garmin_workout_id: result.workoutId } : {}),
        })
        .eq("user_id", s.userId)
        .eq("workout_date", s.date)
        .eq("workout_key", s.key);
      check("registrar envio", error);
    },
    async find(s) {
      const { data, error } = await db
        .from("garmin_workout_sends")
        .select("status, garmin_workout_id")
        .eq("user_id", s.userId)
        .eq("workout_date", s.date)
        .eq("workout_key", s.key)
        .maybeSingle();
      check("ler envio", error);
      const row = data as { status: GarminSendStatus; garmin_workout_id: number | null } | null;
      return row && { status: row.status, workoutId: row.garmin_workout_id };
    },
    async move(s, date) {
      const { error } = await db
        .from("garmin_workout_sends")
        .update({ workout_date: date, updated_at: new Date().toISOString() })
        .eq("user_id", s.userId)
        .eq("workout_date", s.date)
        .eq("workout_key", s.key);
      check("mudar envio de dia", error);
    },
    async remove(s) {
      const { error } = await db
        .from("garmin_workout_sends")
        .delete()
        .eq("user_id", s.userId)
        .eq("workout_date", s.date)
        .eq("workout_key", s.key);
      check("apagar envio", error);
    },
    async listSent(userId, since) {
      const { data, error } = await db
        .from("garmin_workout_sends")
        .select("workout_date, workout_key, garmin_workout_id")
        .eq("user_id", userId)
        .eq("status", "sent")
        .not("garmin_workout_id", "is", null)
        .gte("workout_date", since);
      check("listar envios", error);
      return (
        data as { workout_date: string; workout_key: string; garmin_workout_id: number }[]
      ).map((r) => ({ date: r.workout_date, key: r.workout_key, workoutId: r.garmin_workout_id }));
    },
    async listAthletes(since) {
      const { data, error } = await db
        .from("garmin_workout_sends")
        .select("user_id")
        .eq("status", "sent")
        .gte("workout_date", since)
        .order("user_id");
      check("listar atletas com envios", error);
      return [...new Set((data as { user_id: string }[]).map((r) => r.user_id))];
    },
    async record(a) {
      const { error } = await db.from("garmin_send_log").insert({
        user_id: a.userId,
        workout_date: a.date,
        workout_key: a.key,
        operation: a.operation,
        result: a.result,
        step: a.step,
        http_status: a.httpStatus,
        duration_ms: a.durationMs,
      });
      check("registrar tentativa de envio", error);
    },
  };
}

export function createGarminActivityStore(db: Db): GarminWebhookDeps["activities"] {
  return {
    async receive(userId, run) {
      const { extras } = run;
      const { data, error } = await db.rpc("garmin_receive_activity", {
        _user: userId,
        _run: {
          summary_id: run.summaryId,
          activity_id: run.activityId,
          is_parent: run.isParent,
          parent_summary_id: run.parentSummaryId,
          activity_type: run.type,
          started_at: run.startedAt,
          local_date: run.localDate,
          utc_offset_seconds: run.utcOffset,
          duration_seconds: run.durationSeconds,
          distance_meters: run.distanceMeters,
          avg_heart_rate: run.avgHeartRate,
          is_manual: run.manual,
          max_heart_rate: extras.maxHeartRate,
          max_speed: extras.maxSpeed,
          avg_cadence: extras.avgCadence,
          max_cadence: extras.maxCadence,
          elevation_gain: extras.elevationGain,
          elevation_loss: extras.elevationLoss,
          calories: extras.calories,
          steps: extras.steps,
          device_name: extras.device,
        },
      });
      check("gravar corrida", error);
      return data as GarminReceived;
    },
    async receiveDetails(userId, startedAt, details) {
      const { data, error } = await db.rpc("garmin_receive_run_details", {
        _user: userId,
        _started_at: startedAt,
        _details: details,
      });
      check("gravar detalhes da corrida", error);
      return data as GarminReceived;
    },
  };
}

/** Falhar aqui nunca muda a resposta dada à Garmin. */
export async function saveGarminNotice(db: Db, notice: GarminNotice) {
  const { error } = await db.from("garmin_webhook_log").insert({
    kind: notice.kind,
    status: notice.status,
    duration_ms: notice.durationMs,
    handled: notice.handled,
    skipped: notice.skipped,
  });
  check("registrar aviso", error);
}

export async function deleteOldGarminLogs(db: Db, before: string) {
  const notices = await db.from("garmin_webhook_log").delete().lt("received_at", before);
  const sends = await db.from("garmin_send_log").delete().lt("created_at", before);
  // A versão trocada pela editada; as outras inconsistências esperam análise.
  const replaced = await db
    .from("garmin_activity_issues")
    .delete()
    .eq("kind", "replaced")
    .lt("created_at", before);
  check("limpar avisos antigos", notices.error);
  check("limpar tentativas antigas", sends.error);
  check("limpar versões antigas", replaced.error);
}

/** Aceite dos detalhes por quem já está conectado. Aceitar de novo não muda nada. */
export async function grantRunDetails(db: Db, userId: string, guardianName: string | null) {
  const { error } = await db.from("garmin_consents").insert({
    user_id: userId,
    purpose: "activity_details",
    document_version: GARMIN_CONSENT_VERSION,
    granted_by: guardianName ? "guardian" : "athlete",
    guardian_name: guardianName,
  });
  if (error?.code === "23505") return false;
  check("gravar aceite dos detalhes", error);
  return true;
}

/** Autoriza (companyId) ou retira (null) uma permissão dada à assessoria. */
export async function setGarminCompanyPermission(
  db: Db,
  userId: string,
  purpose: "data" | "details" | "workouts",
  companyId: string | null,
) {
  const { error } = await db
    .from("garmin_company_authorizations")
    .update({ revoked_at: new Date().toISOString() })
    .eq("user_id", userId)
    // Deixar de mostrar as corridas também esconde os detalhes.
    .in("purpose", purpose === "data" ? ["data", "details"] : [purpose])
    .is("revoked_at", null);
  check("retirar autorização da assessoria", error);
  if (!companyId) return;
  const granted = await db
    .from("garmin_company_authorizations")
    .insert({ user_id: userId, company_id: companyId, purpose });
  check("autorizar assessoria", granted.error);
}
