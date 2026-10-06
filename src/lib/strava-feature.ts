// Regra central e única para ocultar/bloquear a criação de NOVAS conexões
// com o Strava (conectar, reconectar) em toda a aplicação — client e
// server. Não afeta conexões já existentes: leitura de status, atualização
// automática de token, sincronização de atividades já autorizadas e
// consulta a atividades salvas continuam funcionando normalmente enquanto
// este valor for `false`. Reativar a funcionalidade é apenas voltar este
// valor para `true` — nenhum outro código precisa mudar.
export const STRAVA_CONNECTION_ENABLED = false;

// Mensagem controlada exibida (client) e retornada (server) sempre que
// alguém tenta iniciar/reiniciar uma conexão com STRAVA_CONNECTION_ENABLED
// desligado.
export const STRAVA_CONNECTION_DISABLED_MESSAGE =
  "A conexão com o Strava está temporariamente indisponível.";

// Ponto único de bloqueio, usado por getStravaConnectUrl e
// handleStravaCallback (server functions) — nenhuma das duas duplica a
// condição, ambas chamam isto como a primeira linha do handler, antes de
// qualquer leitura/escrita no banco. `Response` é um global padrão do
// runtime (Node/Workers), por isso esta função continua pura/testável sem
// nenhuma dependência do TanStack Start.
export function assertStravaConnectionEnabled(): void {
  if (!STRAVA_CONNECTION_ENABLED) {
    throw new Response(STRAVA_CONNECTION_DISABLED_MESSAGE, { status: 503 });
  }
}
