-- Desfaz 20261222120000_garmin_phase1_foundation 20261222150000_garmin_lifecycle
-- 20261222190000_garmin_connect_failures, 20261223120000_garmin_coach_sending
-- e 20261223150000_garmin_activities.
-- NÃO é uma migration: só rodar numa emergência, com aprovação.
--
-- Antes: desconectar as contas pelo app. Apagar as tabelas com alguém conectado
-- perde os tokens, e a autorização continuaria aberta na Garmin.
-- Depois: npx supabase migration repair --linked --status reverted 20261222120000 20261222150000 20261222190000 20261223120000 20261223150000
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
DROP TRIGGER garmin_consents_forget_activities ON public.garmin_consents;
DROP FUNCTION public.garmin_forget_activities();
DROP FUNCTION public.garmin_save_activity(uuid, text, text, timestamptz, date, integer, numeric, smallint, boolean);
DROP TABLE public.garmin_activities;
DROP TRIGGER garmin_connections_forget_sends ON public.garmin_connections;
DROP FUNCTION public.garmin_forget_sends();
DROP FUNCTION public.garmin_claim_send(uuid, date, text, text, uuid, boolean);
DROP FUNCTION public.garmin_user_can_send(uuid, uuid);
DROP TABLE public.garmin_workout_sends;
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
