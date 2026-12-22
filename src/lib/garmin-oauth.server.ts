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
  type GarminKeyring,
} from "./garmin-crypto.server.ts";
import { GARMIN_REDIRECT_URI } from "./garmin-feature.ts";

const AUTHORIZE_URL = "https://connect.garmin.com/oauth2Confirm";
const TOKEN_URL = "https://connectapi.garmin.com/di-oauth2-service/oauth/token";
const USER_URL = "https://apis.garmin.com/wellness-api/rest/user";
const TIMEOUT_MS = 10_000;

export type GarminConfig = { clientId: string; clientSecret: string; ring: GarminKeyring };

export type GarminNewConnection = {
  userId: string;
  garminUserId: string;
  accessTokenEnc: string;
  refreshTokenEnc: string;
  accessExpiresAt: string;
  refreshExpiresAt: string | null;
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
};

export type GarminDeps = {
  config: GarminConfig;
  store: GarminStore;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
};

export type GarminOutcome = "conectado" | "recusado" | "expirado" | "em-uso" | "erro";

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
  { config, store }: Pick<GarminDeps, "config" | "store">,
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

  const requestedAt = Date.now();
  const tokens = await readJson(
    fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code,
        code_verifier: await decryptGarminSecret(config.ring, saved.codeVerifierEnc, {
          userId,
          field: "code_verifier",
        }),
        redirect_uri: GARMIN_REDIRECT_URI,
      }).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }),
    "token",
  );
  const { access_token: access, refresh_token: refresh } = tokens;
  const accessExpiresAt = expiry(requestedAt, tokens.expires_in);
  if (!isText(access) || !isText(refresh) || !accessExpiresAt)
    throw new Error("Garmin: resposta inesperada em token.");

  const get = (path: string) =>
    readJson(
      fetch(`${USER_URL}/${path}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${access}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }),
      path,
    );
  const [user, permissions] = await Promise.all([get("id"), get("permissions")]);
  if (!isText(user.userId)) throw new Error("Garmin: resposta inesperada em id.");
  if (!Array.isArray(permissions) || !permissions.every(isText))
    throw new Error("Garmin: resposta inesperada em permissions.");

  // "in_use": a conta Garmin já é de outro atleta. Não cancelar o registro na
  // Garmin aqui, pois isso derrubaria a conexão desse outro atleta.
  const result = await store.saveConnection({
    userId,
    garminUserId: user.userId,
    accessTokenEnc: await encryptGarminSecret(config.ring, access, {
      userId,
      field: "access_token",
    }),
    refreshTokenEnc: await encryptGarminSecret(config.ring, refresh, {
      userId,
      field: "refresh_token",
    }),
    accessExpiresAt,
    refreshExpiresAt: expiry(requestedAt, tokens.refresh_token_expires_in),
    permissions,
  });
  return result === "saved" ? "conectado" : "em-uso";
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function expiry(from: number, seconds: unknown): string | null {
  return typeof seconds === "number" && seconds > 0
    ? new Date(from + seconds * 1000).toISOString()
    : null;
}

// Os erros citam só a etapa e o status: o corpo pode conter tokens.
async function readJson(
  pending: Promise<Response>,
  step: string,
): Promise<Record<string, unknown>> {
  const res = await pending;
  if (!res.ok) throw new Error(`Garmin: ${step} respondeu ${res.status}.`);
  const body: unknown = await res.json().catch(() => null);
  if (!body || typeof body !== "object") throw new Error(`Garmin: resposta inesperada em ${step}.`);
  return body as Record<string, unknown>;
}
