-- Desfaz 20261228120000_garmin_diagnostics. NÃO é uma migration. Perde o histórico de
-- tentativas. Volte antes o app: a versão nova não registra avisos sem estas colunas
-- (a resposta à Garmin e os envios continuam funcionando).
-- Depois: npx supabase migration repair --linked --status reverted 20261228120000
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP TABLE public.garmin_send_log;
ALTER TABLE public.garmin_webhook_log DROP COLUMN handled, DROP COLUMN skipped;
COMMIT;
