-- Registro dos avisos da Garmin: tipo, resposta e tempo. Só toca em objetos garmin_*.
-- Sem atleta, conteúdo nem endereço (que leva a chave). O cron apaga após 30 dias.
CREATE TABLE public.garmin_webhook_log (
  id          bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  received_at timestamptz NOT NULL DEFAULT now(),
  kind        text        NOT NULL CHECK (kind IN
                ('activities', 'activity-details', 'deregistrations', 'permissions', 'outro')),
  status      smallint    NOT NULL CHECK (status BETWEEN 100 AND 599),
  duration_ms integer     NOT NULL CHECK (duration_ms >= 0)
);
CREATE INDEX garmin_webhook_log_received_at ON public.garmin_webhook_log (received_at);
ALTER TABLE public.garmin_webhook_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.garmin_webhook_log FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, DELETE ON public.garmin_webhook_log TO service_role;
