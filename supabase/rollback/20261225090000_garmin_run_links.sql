-- Desfaz 20261225090000_garmin_run_links. NÃO é uma migration. Apaga os vínculos entre
-- corridas e treinos; corridas e treinos ficam. Volte antes a versão anterior do app.
-- Depois: npx supabase migration repair --linked --status reverted 20261225090000
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP TRIGGER calendar_workouts_unlink_run ON public.calendar_workouts;
DROP FUNCTION public.garmin_unlink_workout();
DROP FUNCTION public.garmin_link_run(uuid, text, text, jsonb, uuid, boolean);
DROP TABLE public.garmin_run_links;
DROP FUNCTION public.garmin_save_activity(uuid, text, text, timestamptz, date, integer, numeric, smallint, boolean, integer);
ALTER TABLE public.garmin_activities DROP COLUMN utc_offset_seconds;
CREATE FUNCTION public.garmin_save_activity(
  _user uuid, _summary_id text, _type text, _started_at timestamptz, _local_date date,
  _duration integer, _distance numeric, _heart_rate smallint, _manual boolean)
RETURNS boolean
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.garmin_consents
   WHERE user_id = _user AND purpose = 'activities' AND revoked_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.garmin_activities
    (user_id, summary_id, activity_type, started_at, local_date, duration_seconds,
     distance_meters, avg_heart_rate, is_manual)
  VALUES (_user, _summary_id, _type, _started_at, _local_date, _duration, _distance,
          _heart_rate, _manual)
  ON CONFLICT (user_id, summary_id) DO UPDATE SET
    activity_type = EXCLUDED.activity_type, started_at = EXCLUDED.started_at,
    local_date = EXCLUDED.local_date, duration_seconds = EXCLUDED.duration_seconds,
    distance_meters = EXCLUDED.distance_meters, avg_heart_rate = EXCLUDED.avg_heart_rate,
    is_manual = EXCLUDED.is_manual, received_at = now();
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.garmin_save_activity(uuid, text, text, timestamptz, date, integer, numeric, smallint, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.garmin_save_activity(uuid, text, text, timestamptz, date, integer, numeric, smallint, boolean)
  TO service_role;
COMMIT;
