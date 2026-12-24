-- Desfaz 20261224210000_garmin_recent_runs_device. NÃO é uma migration. O app novo
-- funciona sem a coluna: só deixa de mostrar o modelo do relógio na lista do treinador.
-- Depois: npx supabase migration repair --linked --status reverted 20261224210000
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP FUNCTION public.garmin_recent_runs(uuid, date);
CREATE FUNCTION public.garmin_recent_runs(_viewer uuid, _since date)
RETURNS TABLE (athlete_id uuid, student_id uuid, full_name text, plan_type text, summary_id text,
  local_date date, duration_seconds integer, distance_meters numeric, avg_heart_rate smallint, is_manual boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.user_id, s.id, s.full_name,
    (SELECT p.plan_type::text FROM public.training_plans p
      WHERE p.student_id = s.id AND p.status = 'ativa' ORDER BY p.updated_at DESC LIMIT 1),
    a.summary_id, a.local_date, a.duration_seconds, a.distance_meters, a.avg_heart_rate, a.is_manual
  FROM public.company_members m
  JOIN public.students s ON s.company_id = m.company_id AND s.user_id IS NOT NULL AND s.user_id <> _viewer
  JOIN public.garmin_connections c ON c.user_id = s.user_id AND c.status = 'connected'
  JOIN public.garmin_activities a ON a.user_id = s.user_id AND a.local_date >= _since
  WHERE m.user_id = _viewer AND public.garmin_user_can_view(_viewer, s.user_id, 'activities')
  ORDER BY a.started_at DESC LIMIT 200
$$;
REVOKE ALL ON FUNCTION public.garmin_recent_runs(uuid, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.garmin_recent_runs(uuid, date) TO service_role;
COMMIT;
