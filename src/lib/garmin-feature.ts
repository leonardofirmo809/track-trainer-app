// Integração Garmin Connect — Fase 0: endpoint de callback reservado, inerte.
//
// A URL abaixo é a cadastrada no portal da Garmin e deve bater exatamente
// com o redirect_uri usado no fluxo OAuth 2.0 PKCE. Não renomear sem
// atualizar o cadastro.
//
// Nesta fase não existe troca de código, credencial, chamada à Garmin nem
// acesso ao banco. O fluxo real (state de uso único, code_verifier, tokens
// cifrados) entra na Fase 1; ligar esta constante sozinha não ativa nada.
export const GARMIN_CONNECTION_ENABLED = false;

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
