-- Integração Garmin Connect — corridas recebidas. Só toca em objetos garmin_*.
-- Guarda só o que a tela usa: sem trajeto, localização nem o aviso original.
CREATE TABLE public.garmin_activities (
  user_id          uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  summary_id       text        NOT NULL CHECK (summary_id <> '' AND length(summary_id) <= 200),
  activity_type    text        NOT NULL CHECK (length(activity_type) <= 60),
  started_at       timestamptz NOT NULL,
  -- Dia no fuso do relógio: é ele que casa com o dia do treino.
  local_date       date        NOT NULL,
  duration_seconds integer     NOT NULL CHECK (duration_seconds >= 0),
  distance_meters  numeric     CHECK (distance_meters >= 0),
  avg_heart_rate   smallint    CHECK (avg_heart_rate > 0),
  is_manual        boolean     NOT NULL DEFAULT false,
  received_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, summary_id)
);
CREATE INDEX garmin_activities_user_date ON public.garmin_activities (user_id, local_date DESC);
ALTER TABLE public.garmin_activities ENABLE ROW LEVEL SECURITY;
-- Leitura só pelo backend, que aplica garmin_user_can_view.
REVOKE ALL ON public.garmin_activities FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.garmin_activities TO service_role;

-- Grava ou atualiza uma corrida. A trava no consentimento impede que uma corrida
-- entre enquanto o atleta retira a autorização.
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

-- Retirou o consentimento (ou desconectou, que retira todos): apaga as corridas.
CREATE FUNCTION public.garmin_forget_activities() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM public.garmin_activities WHERE user_id = NEW.user_id;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.garmin_forget_activities() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER garmin_consents_forget_activities AFTER UPDATE OF revoked_at ON public.garmin_consents
  FOR EACH ROW WHEN (NEW.purpose = 'activities' AND OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL)
  EXECUTE FUNCTION public.garmin_forget_activities();
