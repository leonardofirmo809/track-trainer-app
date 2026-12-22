// Chave geral da integração Garmin Connect.
//
// A URL abaixo é a cadastrada no portal da Garmin e deve bater exatamente
// com o redirect_uri usado no fluxo OAuth 2.0 PKCE. Não renomear sem
// atualizar o cadastro.
//
// false = desligada para todos, exceto os ids em GARMIN_TEST_USER_IDS (secret
// do Worker, separados por vírgula). Antes de virar true: aplicar a migration
// garmin_phase1, ter "desconectar" pronto e citar a Garmin na política de
// privacidade.
export const GARMIN_CONNECTION_ENABLED = false;

/** Quem pode conectar. Lista vazia ou ausente não libera ninguém. */
export function isGarminEnabledFor(userId: string, testUserIds: string | undefined): boolean {
  return GARMIN_CONNECTION_ENABLED || garminTestUsers(testUserIds).includes(userId);
}

/** false = o callback responde "indisponível" sem nem ler a requisição. */
export function isGarminCallbackOpen(testUserIds: string | undefined): boolean {
  return GARMIN_CONNECTION_ENABLED || garminTestUsers(testUserIds).length > 0;
}

function garminTestUsers(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
}

export const GARMIN_CALLBACK_PATH = "/api/integrations/garmin/callback";
export const GARMIN_REDIRECT_URI = `https://app.8020pace.com.br${GARMIN_CALLBACK_PATH}`;
export const GARMIN_UNAVAILABLE_PATH = "/integracoes/garmin/indisponivel";

export const GARMIN_UNAVAILABLE_MESSAGE =
  "A conexão com o Garmin Connect ainda não está disponível no 8020Pace.";

/**
 * Resposta do callback enquanto a integração está desativada. Não recebe a
 * requisição de propósito: code/state/error nunca são lidos, registrados em
 * log nem repassados no redirecionamento.
 */
export function garminUnavailableResponse(): Response {
  return new Response(null, {
    status: 303,
    headers: {
      Location: GARMIN_UNAVAILABLE_PATH,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}

/** Prova, no retorno, que é o mesmo navegador que iniciou a conexão. */
export const GARMIN_BROWSER_COOKIE = "__Secure-garmin_oauth";

/** Volta para a tela da conta sem repassar code/state e já apagando o cookie. */
export function garminOutcomeResponse(outcome: string): Response {
  return new Response(null, {
    status: 303,
    headers: {
      Location: `/minha-conta?garmin=${encodeURIComponent(outcome)}`,
      "Set-Cookie": `${GARMIN_BROWSER_COOKIE}=; Path=${GARMIN_CALLBACK_PATH}; Max-Age=0; HttpOnly; Secure; SameSite=Lax`,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}
