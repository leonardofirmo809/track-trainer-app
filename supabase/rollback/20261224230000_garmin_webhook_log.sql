-- Desfaz 20261224230000_garmin_webhook_log. NÃO é uma migration. O app funciona sem a
-- tabela: só deixa de registrar os avisos (e anota a falha no log do Worker).
-- Depois: npx supabase migration repair --linked --status reverted 20261224230000
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP TABLE public.garmin_webhook_log;
COMMIT;
