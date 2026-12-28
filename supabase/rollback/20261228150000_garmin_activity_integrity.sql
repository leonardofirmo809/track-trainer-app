-- Desfaz 20261228150000_garmin_activity_integrity. NÃO é uma migration. Volte ANTES o
-- app: a versão nova não grava nem lista corridas sem estes objetos. Perde o registro das
-- inconsistências; as corridas ficam. Atenção: a atividade principal e as partes de uma
-- composta voltam a contar juntas.
-- Depois: npx supabase migration repair --linked --status reverted 20261228150000
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP FUNCTION public.garmin_receive_activity(uuid, jsonb);
DROP FUNCTION public.garmin_receive_run_details(uuid, timestamptz, jsonb);
DROP FUNCTION public.garmin_details_size(jsonb);

CREATE OR REPLACE FUNCTION public.garmin_link_run(
  _user uuid, _summary_id text, _ref text, _planned jsonb, _by uuid, _manual boolean)
RETURNS boolean
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  INSERT INTO public.garmin_run_links (user_id, summary_id, workout_ref, planned, is_manual, linked_by)
  VALUES (_user, _summary_id, _ref, _planned, _manual, _by) ON CONFLICT DO NOTHING;
  IF FOUND THEN RETURN true; END IF;
  IF NOT _manual THEN RETURN false; END IF;
  UPDATE public.garmin_run_links
     SET workout_ref = _ref, planned = _planned, is_manual = true, linked_by = _by, linked_at = now()
   WHERE user_id = _user AND summary_id = _summary_id;
  RETURN FOUND;
EXCEPTION WHEN unique_violation OR foreign_key_violation THEN RETURN false;
END $$;

CREATE OR REPLACE FUNCTION public.garmin_recent_runs(_viewer uuid, _since date)
RETURNS TABLE (athlete_id uuid, student_id uuid, full_name text, plan_type text, summary_id text,
  local_date date, duration_seconds integer, distance_meters numeric, avg_heart_rate smallint,
  is_manual boolean, device_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.user_id, s.id, s.full_name,
    (SELECT p.plan_type::text FROM public.training_plans p
      WHERE p.student_id = s.id AND p.status = 'ativa' ORDER BY p.updated_at DESC LIMIT 1),
    a.summary_id, a.local_date, a.duration_seconds, a.distance_meters, a.avg_heart_rate, a.is_manual,
    CASE WHEN a.device_name IS NOT NULL
          AND public.garmin_user_can_view(_viewer, s.user_id, 'activity_details')
         THEN a.device_name END
  FROM public.company_members m
  JOIN public.students s ON s.company_id = m.company_id AND s.user_id IS NOT NULL AND s.user_id <> _viewer
  JOIN public.garmin_connections c ON c.user_id = s.user_id AND c.status = 'connected'
  JOIN public.garmin_activities a ON a.user_id = s.user_id AND a.local_date >= _since
  WHERE m.user_id = _viewer AND public.garmin_user_can_view(_viewer, s.user_id, 'activities')
  ORDER BY a.started_at DESC LIMIT 200
$$;

CREATE OR REPLACE FUNCTION public.garmin_forget_sends() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM public.garmin_workout_sends WHERE user_id = NEW.user_id;
  RETURN NULL;
END $$;

DROP VIEW public.garmin_runs;
DROP TABLE public.garmin_run_choices;
DROP TABLE public.garmin_activity_issues;
ALTER TABLE public.garmin_activities DROP COLUMN activity_id, DROP COLUMN is_parent,
  DROP COLUMN parent_summary_id, DROP COLUMN counted;
COMMIT;
