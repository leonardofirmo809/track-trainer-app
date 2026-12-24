-- Crédito exigido pela Garmin: a lista do treinador mostra "Garmin [modelo]". O
-- modelo só sai para quem o atleta deixou ver os detalhes; senão, fica nulo.
DROP FUNCTION public.garmin_recent_runs(uuid, date);
CREATE FUNCTION public.garmin_recent_runs(_viewer uuid, _since date)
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
REVOKE ALL ON FUNCTION public.garmin_recent_runs(uuid, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.garmin_recent_runs(uuid, date) TO service_role;
