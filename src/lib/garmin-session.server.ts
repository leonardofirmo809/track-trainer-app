// Vida da conexão Garmin depois do OAuth: renovar, desconectar, reagir a
// mudanças na Garmin e liberar (ou não) a sincronização. Sem framework: recebe
// banco e rede por parâmetro.
//
// Regra geral: na dúvida, para. Falha temporária nunca apaga a conexão; só um
// token comprovadamente recusado ou vencido, um aviso de desregistro da Garmin
// ou o pedido do atleta encerram.
import {
  GarminApiError,
  deleteGarminRegistration,
  getGarminPermissions,
  requestGarminTokens,
  type GarminConfig,
  type GarminFetch,
} from "./garmin-api.server.ts";
import { GARMIN_PERMISSION_FOR, type GarminPurpose } from "./garmin-consent.ts";
import { decryptGarminSecret } from "./garmin-crypto.server.ts";
import { sealGarminTokens, type GarminSealedTokens } from "./garmin-oauth.server.ts";

/** Folga recomendada pela Garmin antes do vencimento do access token. */
const EXPIRY_MARGIN_MS = 600_000;
/** Maior que o timeout da chamada: um processo que morreu não prende a conta. */
const LOCK_MS = 30_000;
const LOCK_WAIT_MS = 15_000;
/** Renova quem está parado antes que o refresh token (cerca de 90 dias) vença. */
const RENEW_BEFORE_MS = 30 * 86_400_000;
const MAINTENANCE_BATCH = 8;
/** Numa conexão mais nova que isto, um desregistro pode ser da conexão anterior. */
const LATE_NOTICE_MS = 3_600_000;

export type GarminDisconnectReason = "athlete" | "garmin" | "token_invalid" | "token_expired";
export type GarminSource = "athlete" | "garmin" | "system";

export type GarminConnectStep = "token" | "id" | "permissions" | "save";

// Campos fechados de propósito: não há onde colocar token, código ou resposta.
export type GarminAuditEvent = {
  userId: string;
  event:
    | "consent_granted"
    | "consent_revoked"
    | "connected"
    | "account_in_use"
    | "connect_failed"
    | "refreshed"
    | "refresh_failed"
    | "disconnect_requested"
    | "revoke_failed"
    | "disconnected"
    | "permissions_changed"
    | "permissions_check_failed";
  source: GarminSource;
  purpose?: GarminPurpose;
  reason?: GarminDisconnectReason;
  httpStatus?: number | null;
  step?: GarminConnectStep;
};

export type GarminLiveConnection = {
  userId: string;
  status: "connected" | "suspended";
  accessTokenEnc: string;
  refreshTokenEnc: string;
  accessExpiresAt: string | null;
  refreshExpiresAt: string | null;
  permissions: string[];
  connectedAt: string;
  disconnectRequested: boolean;
};

export type GarminSessionStore = {
  /** null quando não existe ou já foi desconectada. */
  getLive(userId: string): Promise<GarminLiveConnection | null>;
  findUserByGarminId(garminUserId: string): Promise<string | null>;
  /** Atômico: true para um único chamador por vez e só se o token não mudou. */
  lockRefresh(userId: string, refreshTokenEnc: string, until: string): Promise<boolean>;
  unlockRefresh(userId: string, refreshTokenEnc: string): Promise<void>;
  /** Grava e solta a trava; false se a conexão foi encerrada no meio. */
  saveRefreshed(
    userId: string,
    previousRefreshEnc: string,
    tokens: GarminSealedTokens,
  ): Promise<boolean>;
  /** Também reativa uma conexão suspensa, exceto se o atleta pediu para sair. */
  savePermissions(userId: string, permissions: string[]): Promise<void>;
  suspend(userId: string): Promise<void>;
  requestDisconnect(userId: string): Promise<boolean>;
  finishDisconnect(
    userId: string,
    reason: GarminDisconnectReason,
    expectedRefreshEnc: string | null,
  ): Promise<boolean>;
  hasConsent(userId: string, purpose: GarminPurpose): Promise<boolean>;
  /** Suspensas ou com refresh token vencendo antes da data, mais antigas primeiro. */
  listForMaintenance(renewBefore: string, limit: number): Promise<GarminLiveConnection[]>;
  audit(event: GarminAuditEvent): Promise<void>;
};

export type GarminSessionDeps = {
  config: GarminConfig;
  store: GarminSessionStore;
  fetch: GarminFetch;
  sleep?: (ms: number) => Promise<void>;
};

/** A conexão acabou: não adianta tentar de novo sem o atleta reconectar. */
export class GarminEndedError extends Error {
  constructor() {
    super("Garmin: conexão encerrada.");
  }
}
/** Falta conexão ativa, permissão na Garmin ou consentimento. */
export class GarminNotAllowedError extends Error {
  constructor() {
    super("Garmin: sincronização não autorizada pelo atleta.");
  }
}

async function end(
  { store }: GarminSessionDeps,
  row: GarminLiveConnection,
  reason: GarminDisconnectReason,
): Promise<GarminEndedError> {
  if (await store.finishDisconnect(row.userId, reason, row.refreshTokenEnc))
    await store.audit({ userId: row.userId, event: "disconnected", source: "system", reason });
  return new GarminEndedError();
}

/**
 * Conexão com access token utilizável, renovando se preciso.
 * `rejected`: cifra de um access token que a Garmin acabou de recusar.
 */
async function ensureFresh(
  deps: GarminSessionDeps,
  userId: string,
  rejected?: string,
): Promise<GarminLiveConnection> {
  const { store, config } = deps;
  const sleep = deps.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let waited = 0; ; waited += 500) {
    const row = await store.getLive(userId);
    if (!row) throw new GarminEndedError();
    const usableUntil = Date.parse(row.accessExpiresAt ?? "") - EXPIRY_MARGIN_MS;
    if (row.accessTokenEnc !== rejected && usableUntil > Date.now()) return row;
    if (row.refreshExpiresAt && Date.parse(row.refreshExpiresAt) <= Date.now())
      throw await end(deps, row, "token_expired");

    const until = new Date(Date.now() + LOCK_MS).toISOString();
    if (await store.lockRefresh(userId, row.refreshTokenEnc, until)) {
      let sealed: GarminSealedTokens;
      try {
        const tokens = await requestGarminTokens(deps.fetch, config, {
          grant_type: "refresh_token",
          refresh_token: await decryptGarminSecret(config.ring, row.refreshTokenEnc, {
            userId,
            field: "refresh_token",
          }),
        });
        sealed = await sealGarminTokens(config, userId, tokens);
      } catch (e) {
        if (e instanceof GarminApiError && e.invalidGrant)
          throw await end(deps, row, "token_invalid");
        await store.unlockRefresh(userId, row.refreshTokenEnc);
        await store.audit({
          userId,
          event: "refresh_failed",
          source: "system",
          httpStatus: e instanceof GarminApiError ? e.status : null,
        });
        throw e;
      }
      // O token antigo já não vale: perder esta gravação obrigaria a reconectar.
      const save = () => store.saveRefreshed(userId, row.refreshTokenEnc, sealed);
      const saved = await save().catch(async () => {
        await sleep(300);
        return save();
      });
      if (!saved) throw new GarminEndedError();
      await store.audit({ userId, event: "refreshed", source: "system" });
      return { ...row, ...sealed };
    }
    // Outro processo está renovando: espera e usa o resultado dele.
    if (waited >= LOCK_WAIT_MS) throw new GarminApiError("renovação em andamento", null);
    await sleep(500);
  }
}

/** Executa com um token válido; se a Garmin o recusar, renova e tenta uma vez mais. */
async function withAccess<T>(
  deps: GarminSessionDeps,
  userId: string,
  run: (access: string) => Promise<T>,
): Promise<T> {
  const attempt = async (row: GarminLiveConnection) =>
    run(
      await decryptGarminSecret(deps.config.ring, row.accessTokenEnc, {
        userId,
        field: "access_token",
      }),
    );
  const isRejected = (e: unknown) => e instanceof GarminApiError && e.status === 401;

  const row = await ensureFresh(deps, userId);
  try {
    return await attempt(row);
  } catch (e) {
    if (!isRejected(e)) throw e;
  }
  const renewed = await ensureFresh(deps, userId, row.accessTokenEnc);
  try {
    return await attempt(renewed);
  } catch (e) {
    // Token recém-emitido e ainda recusado: a autorização não existe mais.
    if (isRejected(e)) throw await end(deps, renewed, "token_invalid");
    throw e;
  }
}

/** Conexão ativa, permissão na Garmin e consentimento, os três ao mesmo tempo. */
export async function isGarminSyncAllowed(
  store: Pick<GarminSessionStore, "getLive" | "hasConsent">,
  userId: string,
  purpose: GarminPurpose,
): Promise<boolean> {
  const row = await store.getLive(userId);
  return (
    row?.status === "connected" &&
    row.permissions.includes(GARMIN_PERMISSION_FOR[purpose]) &&
    (await store.hasConsent(userId, purpose))
  );
}

/**
 * ÚNICA porta para buscar ou enviar dados do atleta. Confere conexão, permissão
 * e consentimento imediatamente antes de cada chamada, inclusive após renovar.
 */
export async function withGarminSync<T>(
  deps: GarminSessionDeps,
  userId: string,
  purpose: GarminPurpose,
  run: (access: string) => Promise<T>,
): Promise<T> {
  const assertAllowed = async () => {
    if (!(await isGarminSyncAllowed(deps.store, userId, purpose)))
      throw new GarminNotAllowedError();
  };
  await assertAllowed();
  return withAccess(deps, userId, async (access) => {
    await assertAllowed();
    return run(access);
  });
}

/**
 * Para o uso na hora e revoga na Garmin. "pending": já paramos, mas a Garmin
 * não confirmou; a manutenção tenta de novo.
 */
export async function disconnectGarmin(
  deps: GarminSessionDeps,
  userId: string,
  source: GarminSource = "athlete",
): Promise<"disconnected" | "pending"> {
  const { store } = deps;
  if (!(await store.requestDisconnect(userId))) return "disconnected";
  if (source === "athlete") await store.audit({ userId, event: "disconnect_requested", source });
  try {
    await withAccess(deps, userId, (access) => deleteGarminRegistration(deps.fetch, access));
  } catch (e) {
    if (e instanceof GarminEndedError) return "disconnected";
    await store.audit({
      userId,
      event: "revoke_failed",
      source,
      httpStatus: e instanceof GarminApiError ? e.status : null,
    });
    return "pending";
  }
  if (await store.finishDisconnect(userId, "athlete", null))
    await store.audit({ userId, event: "disconnected", source, reason: "athlete" });
  return "disconnected";
}

/**
 * Aviso de desregistro: a autorização acabou na Garmin, então só encerra aqui.
 * Quem acabou de reconectar pode receber o aviso atrasado da conexão anterior:
 * nesse caso a Garmin confirma se a atual vale. Sem resposta dela, suspende e a
 * manutenção decide.
 */
export async function handleGarminDeregistration(
  deps: GarminSessionDeps,
  userId: string,
): Promise<void> {
  const { store } = deps;
  const row = await store.getLive(userId);
  if (!row) return;
  if (!row.disconnectRequested && Date.now() - Date.parse(row.connectedAt) < LATE_NOTICE_MS) {
    try {
      return await refreshGarminPermissions(deps, userId, "garmin");
    } catch (e) {
      // 403 junto com o aviso: a Garmin não reconhece mais este atleta.
      if (!(e instanceof GarminApiError && e.status === 403)) throw e;
    }
  }
  if (await store.finishDisconnect(userId, "garmin", null))
    await store.audit({ userId, event: "disconnected", source: "garmin", reason: "garmin" });
}

/** Relê as permissões na Garmin. Sem confirmação, suspende até conseguir. */
export async function refreshGarminPermissions(
  deps: GarminSessionDeps,
  userId: string,
  source: GarminSource,
): Promise<void> {
  const { store } = deps;
  try {
    const permissions = await withAccess(deps, userId, (access) =>
      getGarminPermissions(deps.fetch, access),
    );
    await store.savePermissions(userId, permissions);
    await store.audit({ userId, event: "permissions_changed", source });
  } catch (e) {
    if (e instanceof GarminEndedError) return;
    await store.suspend(userId);
    await store.audit({
      userId,
      event: "permissions_check_failed",
      source,
      httpStatus: e instanceof GarminApiError ? e.status : null,
    });
    throw e;
  }
}

/** Tarefa agendada: conclui o que ficou pendente e renova quem está parado. */
export async function runGarminMaintenance(
  deps: GarminSessionDeps,
): Promise<{ done: number; failed: number }> {
  const renewBefore = new Date(Date.now() + RENEW_BEFORE_MS).toISOString();
  const rows = await deps.store.listForMaintenance(renewBefore, MAINTENANCE_BATCH);
  let failed = 0;
  for (const row of rows) {
    try {
      if (row.disconnectRequested) {
        if ((await disconnectGarmin(deps, row.userId, "system")) === "pending") failed++;
      } else if (row.status === "suspended") {
        await refreshGarminPermissions(deps, row.userId, "system");
      } else {
        await ensureFresh(deps, row.userId, row.accessTokenEnc);
      }
    } catch (e) {
      if (!(e instanceof GarminEndedError)) failed++;
    }
  }
  return { done: rows.length - failed, failed };
}
