-- Diagnóstico da integração Garmin: por que um aviso não foi aproveitado e o
-- histórico das tentativas de envio. Só toca em objetos garmin_*; nada existente é
-- alterado ou apagado. Sem conteúdo de treino, dado de saúde, token nem endereço.

-- ── 1. Avisos: quantos itens foram aproveitados e por que os outros não ─────
ALTER TABLE public.garmin_webhook_log
  -- Nulos nos avisos registrados antes desta migration.
  ADD COLUMN handled integer CHECK (handled >= 0),
  -- {"motivo": quantidade}; os motivos estão em garmin-webhook.server.ts.
  ADD COLUMN skipped jsonb CHECK (jsonb_typeof(skipped) = 'object' AND octet_length(skipped::text) <= 500);

-- ── 2. Tentativas de envio ──────────────────────────────────────────────────
-- garmin_workout_sends guarda só a situação atual; aqui fica cada tentativa. O cron
-- apaga após 30 dias.
CREATE TABLE public.garmin_send_log (
  id           bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at   timestamptz NOT NULL DEFAULT now(),
  user_id      uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  workout_date date        NOT NULL,
  workout_key  text        NOT NULL CHECK (workout_key <> '' AND length(workout_key) <= 60),
  -- cleanup = apagar a cópia antiga; falhou, o treino pode aparecer repetido.
  operation    text        NOT NULL CHECK (operation IN ('send', 'move', 'remove', 'cleanup')),
  -- accepted = a API aceitou. Não quer dizer que o treino chegou ao relógio.
  result       text        NOT NULL CHECK (result IN ('accepted', 'unconfirmed', 'failed')),
  step         text        CHECK (step IN
                 ('authorization', 'token', 'workout', 'structure', 'schedule', 'internal')),
  http_status  smallint    CHECK (http_status BETWEEN 100 AND 599),
  duration_ms  integer     NOT NULL CHECK (duration_ms >= 0),
  CHECK ((result = 'accepted') = (step IS NULL))
);
CREATE INDEX garmin_send_log_user ON public.garmin_send_log (user_id, created_at DESC);
CREATE INDEX garmin_send_log_created_at ON public.garmin_send_log (created_at);
ALTER TABLE public.garmin_send_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.garmin_send_log FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, DELETE ON public.garmin_send_log TO service_role;
