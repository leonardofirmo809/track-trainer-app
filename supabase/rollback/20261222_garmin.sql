-- Desfaz 20261222120000_garmin_phase1_foundation 20261222150000_garmin_lifecycle
-- e 20261222190000_garmin_connect_failures.
-- NÃO é uma migration: só rodar numa emergência, com aprovação.
--
-- Antes: desconectar as contas pelo app. Apagar as tabelas com alguém conectado
-- perde os tokens, e a autorização continuaria aberta na Garmin.
-- Depois: npx supabase migration repair --linked --status reverted 20261222120000 20261222150000 20261222190000
--
-- Só toca em objetos garmin_*. Sem CASCADE: se algo passar a depender deles, falha
-- e nada é apagado.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.garmin_connections WHERE status <> 'disconnected') THEN
    RAISE EXCEPTION 'Há contas Garmin conectadas: desconecte pelo app antes.';
  END IF;
END $$;
DROP FUNCTION public.garmin_finish_disconnect(uuid, text, text);
DROP FUNCTION public.garmin_request_disconnect(uuid);
DROP FUNCTION public.garmin_can_view(uuid, text);
DROP FUNCTION public.garmin_user_can_view(uuid, uuid, text);
DROP TABLE public.garmin_audit_events;
DROP TABLE public.garmin_company_authorizations;
DROP TABLE public.garmin_consents;
DROP TABLE public.garmin_oauth_states;
DROP TABLE public.garmin_connections;
COMMIT;
