// Fluxo OAuth 2.0 PKCE da Garmin, sem banco nem framework: recebe o
// armazenamento e o fetch por parâmetro, para ser testado com a Garmin
// simulada (tests/support/garmin-mock.ts).
//
// O retorno só é aceito com as duas provas: o state de uso único e o cookie do
// navegador que iniciou a conexão. Sem o cookie, um link de autorização
// repassado ligaria a conta Garmin de uma pessoa ao login de outra.
import {
  decryptGarminSecret,
  encryptGarminSecret,
  garminCodeChallenge,
  hashGarminToken,
  loadGarminKeyring,
  randomGarminToken,
} from "./garmin-crypto.server.ts";
import {
  GarminApiError,
  getGarminPermissions,
  getGarminUserId,
  requestGarminTokens,
  type GarminConfig,
  type GarminFetch,
  type GarminTokens,
} from "./garmin-api.server.ts";
import type { GarminAuditEvent, GarminConnectStep } from "./garmin-session.server.ts";
import { GARMIN_REDIRECT_URI } from "./garmin-feature.ts";

const AUTHORIZE_URL = "https://connect.garmin.com/oauth2Confirm";

export type GarminSealedTokens = {
  accessTokenEnc: string;
  refreshTokenEnc: string;
  accessExpiresAt: string;
  refreshExpiresAt: string | null;
};

export type GarminNewConnection = GarminSealedTokens & {
  userId: string;
  garminUserId: string;
  permissions: string[];
};

export type GarminStore = {
  saveState(row: {
    stateHash: string;
    browserHash: string;
    userId: string;
    codeVerifierEnc: string;
  }): Promise<void>;
  /** Apaga e devolve numa operação só: duas chamadas nunca recebem o mesmo state. */
  consumeState(
    stateHash: string,
    browserHash: string,
  ): Promise<{ userId: string; codeVerifierEnc: string } | null>;
  saveConnection(row: GarminNewConnection): Promise<"saved" | "in_use">;
  disconnectedSince(userId: string, since: string): Promise<boolean>;
  audit(event: GarminAuditEvent): Promise<void>;
};

export type GarminDeps = {
  config: GarminConfig;
  store: GarminStore;
  fetch: GarminFetch;
};

export type GarminOutcome = "conectado" | "recusado" | "expirado" | "em-uso" | "aguarde" | "erro";

// Visto na prática: conectar logo após desconectar falhou, e minutos depois funcionou.
const RECENT_DISCONNECT_MS = 10 * 60_000;

export async function loadGarminConfig(
  env: Record<string, string | undefined>,
): Promise<GarminConfig> {
  const clientId = env.GARMIN_CLIENT_ID?.trim();
  const clientSecret = env.GARMIN_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret)
    throw new Error("GARMIN_CLIENT_ID ou GARMIN_CLIENT_SECRET não configurado.");
  return { clientId, clientSecret, ring: await loadGarminKeyring(env.GARMIN_TOKEN_KEYS) };
}

export async function startGarminOAuth(
  { config, store }: { config: GarminConfig; store: Pick<GarminStore, "saveState"> },
  userId: string,
): Promise<{ url: string; browserToken: string }> {
  const state = randomGarminToken();
  const browserToken = randomGarminToken();
  const verifier = randomGarminToken();
  await store.saveState({
    stateHash: await hashGarminToken(state),
    browserHash: await hashGarminToken(browserToken),
    userId,
    codeVerifierEnc: await encryptGarminSecret(config.ring, verifier, {
      userId,
      field: "code_verifier",
    }),
  });
  const url = new URL(AUTHORIZE_URL);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: config.clientId,
    redirect_uri: GARMIN_REDIRECT_URI,
    state,
    code_challenge: await garminCodeChallenge(verifier),
    code_challenge_method: "S256",
  }).toString();
  return { url: url.href, browserToken };
}

export async function finishGarminOAuth(
  { config, store, fetch }: GarminDeps,
  input: { params: URLSearchParams; browserToken: string | undefined },
  isEnabledFor: (userId: string) => boolean,
): Promise<GarminOutcome> {
  const state = input.params.get("state");
  if (!state || !input.browserToken) return "expirado";
  const saved = await store.consumeState(
    await hashGarminToken(state),
    await hashGarminToken(input.browserToken),
  );
  if (!saved) return "expirado";
  const { userId } = saved;
  if (!isEnabledFor(userId)) return "erro";
  const code = input.params.get("code");
  if (!code) return "recusado";

  try {
    return await exchangeAndSave({ config, store, fetch }, userId, code, saved.codeVerifierEnc);
  } catch (e) {
    const api = e instanceof GarminApiError ? e : null;
    await store.audit({
      userId,
      event: "connect_failed",
      source: "athlete",
      step: api ? (api.step as GarminConnectStep) : "save",
      httpStatus: api?.status ?? null,
    });
    const since = new Date(Date.now() - RECENT_DISCONNECT_MS).toISOString();
    if (api && (await store.disconnectedSince(userId, since).catch(() => false))) return "aguarde";
    throw e;
  }
}

async function exchangeAndSave(
  { config, store, fetch }: GarminDeps,
  userId: string,
  code: string,
  codeVerifierEnc: string,
): Promise<GarminOutcome> {
  const tokens = await requestGarminTokens(fetch, config, {
    grant_type: "authorization_code",
    code,
    code_verifier: await decryptGarminSecret(config.ring, codeVerifierEnc, {
      userId,
      field: "code_verifier",
    }),
    redirect_uri: GARMIN_REDIRECT_URI,
  });
  const [garminUserId, permissions] = await Promise.all([
    getGarminUserId(fetch, tokens.access),
    getGarminPermissions(fetch, tokens.access),
  ]);

  // "in_use": a conta Garmin já é de outro atleta. Não cancelar o registro na
  // Garmin aqui, pois isso derrubaria a conexão desse outro atleta.
  const result = await store.saveConnection({
    userId,
    garminUserId,
    ...(await sealGarminTokens(config, userId, tokens)),
    permissions,
  });
  await store.audit({
    userId,
    event: result === "saved" ? "connected" : "account_in_use",
    source: "athlete",
  });
  return result === "saved" ? "conectado" : "em-uso";
}

/** Forma em que os tokens vão para o banco, na conexão e em cada renovação. */
export async function sealGarminTokens(
  config: GarminConfig,
  userId: string,
  tokens: GarminTokens,
): Promise<GarminSealedTokens> {
  const seal = (value: string, field: "access_token" | "refresh_token") =>
    encryptGarminSecret(config.ring, value, { userId, field });
  return {
    accessTokenEnc: await seal(tokens.access, "access_token"),
    refreshTokenEnc: await seal(tokens.refresh, "refresh_token"),
    accessExpiresAt: tokens.accessExpiresAt,
    refreshExpiresAt: tokens.refreshExpiresAt,
  };
}
