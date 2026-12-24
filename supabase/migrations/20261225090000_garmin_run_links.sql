-- Corrida ligada ao treino previsto, e o fuso do relógio. Não altera corridas nem
-- treinos já gravados.

-- ── 1. Fuso do relógio no início da corrida, para mostrar a hora do atleta ──
ALTER TABLE public.garmin_activities
  ADD COLUMN utc_offset_seconds integer CHECK (abs(utc_offset_seconds) <= 86400);
DROP FUNCTION public.garmin_save_activity(uuid, text, text, timestamptz, date, integer, numeric, smallint, boolean);
CREATE FUNCTION public.garmin_save_activity(
  _user uuid, _summary_id text, _type text, _started_at timestamptz, _local_date date,
  _duration integer, _distance numeric, _heart_rate smallint, _manual boolean, _offset integer DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.garmin_consents
   WHERE user_id = _user AND purpose = 'activities' AND revoked_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.garmin_activities
    (user_id, summary_id, activity_type, started_at, local_date, duration_seconds,
     distance_meters, avg_heart_rate, is_manual, utc_offset_seconds)
  VALUES (_user, _summary_id, _type, _started_at, _local_date, _duration, _distance,
          _heart_rate, _manual, _offset)
  ON CONFLICT (user_id, summary_id) DO UPDATE SET
    activity_type = EXCLUDED.activity_type, started_at = EXCLUDED.started_at,
    local_date = EXCLUDED.local_date, duration_seconds = EXCLUDED.duration_seconds,
    distance_meters = EXCLUDED.distance_meters, avg_heart_rate = EXCLUDED.avg_heart_rate,
    is_manual = EXCLUDED.is_manual, utc_offset_seconds = EXCLUDED.utc_offset_seconds,
    received_at = now();
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.garmin_save_activity(uuid, text, text, timestamptz, date, integer, numeric, smallint, boolean, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.garmin_save_activity(uuid, text, text, timestamptz, date, integer, numeric, smallint, boolean, integer)
  TO service_role;

-- ── 2. Vínculos ─────────────────────────────────────────────────────────────
-- Some junto com a corrida (retirada do consentimento ou desconexão).
CREATE TABLE public.garmin_run_links (
  user_id     uuid        NOT NULL,
  summary_id  text        NOT NULL,
  -- "cal:<id>" ou "plan:<distância>:<data original>:<código>". Nulo = a pessoa
  -- disse que a corrida não é de nenhum treino previsto.
  workout_ref text        CHECK (workout_ref ~ '^(cal:[0-9a-f-]{36}|plan:[a-z0-9]{1,10}:\d{4}-\d{2}-\d{2}:.{1,40})$'),
  -- O que estava previsto: a planilha muda e só guarda o ciclo atual.
  planned     jsonb       CHECK (jsonb_typeof(planned) = 'object' AND octet_length(planned::text) <= 1000),
  is_manual   boolean     NOT NULL,
  linked_by   uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  linked_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, summary_id),
  UNIQUE (user_id, workout_ref),
  CHECK ((workout_ref IS NULL) = (planned IS NULL)),
  FOREIGN KEY (user_id, summary_id)
    REFERENCES public.garmin_activities (user_id, summary_id) ON DELETE CASCADE
);
CREATE INDEX garmin_run_links_ref ON public.garmin_run_links (workout_ref);
CREATE INDEX garmin_run_links_linked_by ON public.garmin_run_links (linked_by);
ALTER TABLE public.garmin_run_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.garmin_run_links FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.garmin_run_links TO service_role;

-- O vínculo automático nunca substitui um que já existe. false = nada mudou: já há
-- vínculo, o treino é de outra corrida ou a corrida foi apagada.
CREATE FUNCTION public.garmin_link_run(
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
REVOKE ALL ON FUNCTION public.garmin_link_run(uuid, text, text, jsonb, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.garmin_link_run(uuid, text, text, jsonb, uuid, boolean) TO service_role;

-- Treino excluído do calendário: a corrida fica, sem vínculo.
CREATE FUNCTION public.garmin_unlink_workout() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM public.garmin_run_links WHERE workout_ref = 'cal:' || OLD.id;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.garmin_unlink_workout() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER calendar_workouts_unlink_run AFTER DELETE ON public.calendar_workouts
  FOR EACH ROW EXECUTE FUNCTION public.garmin_unlink_workout();
