-- Desfaz 20261224180000_garmin_run_details. NÃO é uma migration: só numa emergência,
-- com aprovação, e depois de voltar o app para a versão anterior. Apaga os detalhes
-- recebidos; as corridas ficam.
-- Depois: npx supabase migration repair --linked --status reverted 20261224180000
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP TRIGGER garmin_consents_forget_run_details ON public.garmin_consents;
DROP FUNCTION public.garmin_forget_run_details();
DROP FUNCTION public.garmin_save_run_extras(uuid, text, jsonb);
DROP FUNCTION public.garmin_save_run_details(uuid, timestamptz, jsonb);
DROP TABLE public.garmin_run_details;
ALTER TABLE public.garmin_activities
  DROP COLUMN max_heart_rate, DROP COLUMN max_speed, DROP COLUMN avg_cadence,
  DROP COLUMN max_cadence, DROP COLUMN elevation_gain, DROP COLUMN elevation_loss,
  DROP COLUMN calories, DROP COLUMN steps, DROP COLUMN device_name;
CREATE OR REPLACE FUNCTION public.garmin_forget_activities() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM public.garmin_activities WHERE user_id = NEW.user_id;
  RETURN NULL;
END $$;
-- garmin_user_can_view e os CHECKs mais largos ficam: sem linhas 'activity_details' e
-- 'details' ativas, o comportamento é o de antes. O histórico de aceites é preservado.
UPDATE public.garmin_consents SET revoked_at = GREATEST(now(), granted_at)
 WHERE purpose = 'activity_details' AND revoked_at IS NULL;
UPDATE public.garmin_company_authorizations SET revoked_at = GREATEST(now(), granted_at)
 WHERE purpose = 'details' AND revoked_at IS NULL;
COMMIT;
