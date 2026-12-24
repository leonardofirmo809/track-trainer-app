-- Integração Garmin Connect — detalhes das corridas. Só toca em objetos garmin_*.
-- Finalidade própria ('activity_details'): quem já conectou decide sem reconectar, e
-- nada disto é gravado sem esse aceite. Trajeto e local de início nunca são gravados.

-- ── 1. Nova finalidade ──────────────────────────────────────────────────────
ALTER TABLE public.garmin_consents
  DROP CONSTRAINT garmin_consents_purpose_check,
  ADD CONSTRAINT garmin_consents_purpose_check
    CHECK (purpose IN ('activities', 'activity_details', 'health', 'workouts', 'courses'));
ALTER TABLE public.garmin_audit_events
  DROP CONSTRAINT garmin_audit_events_purpose_check,
  ADD CONSTRAINT garmin_audit_events_purpose_check
    CHECK (purpose IN ('activities', 'activity_details', 'health', 'workouts', 'courses'));
-- 'details' = a assessoria vê os detalhes; depende de 'data' (ver as corridas).
ALTER TABLE public.garmin_company_authorizations
  DROP CONSTRAINT garmin_company_authorizations_purpose_check,
  ADD CONSTRAINT garmin_company_authorizations_purpose_check
    CHECK (purpose IN ('data', 'details', 'workouts'));

-- ── 2. Dados ────────────────────────────────────────────────────────────────
ALTER TABLE public.garmin_activities
  ADD COLUMN max_heart_rate   smallint CHECK (max_heart_rate > 0),
  ADD COLUMN max_speed        numeric  CHECK (max_speed >= 0),
  ADD COLUMN avg_cadence      numeric  CHECK (avg_cadence >= 0),
  ADD COLUMN max_cadence      numeric  CHECK (max_cadence >= 0),
  ADD COLUMN elevation_gain   numeric  CHECK (elevation_gain >= 0),
  ADD COLUMN elevation_loss   numeric  CHECK (elevation_loss >= 0),
  ADD COLUMN calories         integer  CHECK (calories >= 0),
  ADD COLUMN steps            integer  CHECK (steps >= 0),
  ADD COLUMN device_name      text     CHECK (length(device_name) <= 60);

-- Voltas e curvas resumidas. O aviso de detalhes tem outro summaryId e pode chegar
-- antes da corrida: o que liga os dois é o instante de início.
CREATE TABLE public.garmin_run_details (
  user_id     uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  started_at  timestamptz NOT NULL,
  details     jsonb       NOT NULL CHECK (octet_length(details::text) <= 400000),
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, started_at)
);
ALTER TABLE public.garmin_run_details ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.garmin_run_details FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.garmin_run_details TO service_role;

-- ── 3. Gravar, sempre com o consentimento travado ───────────────────────────
CREATE FUNCTION public.garmin_save_run_extras(_user uuid, _summary_id text, _extras jsonb)
RETURNS boolean
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.garmin_consents
   WHERE user_id = _user AND purpose = 'activity_details' AND revoked_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.garmin_activities SET
    max_heart_rate = (_extras->>'maxHeartRate')::smallint,
    max_speed      = (_extras->>'maxSpeed')::numeric,
    avg_cadence    = (_extras->>'avgCadence')::numeric,
    max_cadence    = (_extras->>'maxCadence')::numeric,
    elevation_gain = (_extras->>'elevationGain')::numeric,
    elevation_loss = (_extras->>'elevationLoss')::numeric,
    calories       = (_extras->>'calories')::integer,
    steps          = (_extras->>'steps')::integer,
    device_name    = _extras->>'device'
  WHERE user_id = _user AND summary_id = _summary_id;
  RETURN FOUND;
END $$;

CREATE FUNCTION public.garmin_save_run_details(_user uuid, _started_at timestamptz, _details jsonb)
RETURNS boolean
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.garmin_consents
   WHERE user_id = _user AND purpose = 'activity_details' AND revoked_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.garmin_run_details (user_id, started_at, details)
  VALUES (_user, _started_at, _details)
  ON CONFLICT (user_id, started_at) DO UPDATE SET details = EXCLUDED.details, received_at = now();
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.garmin_save_run_extras(uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.garmin_save_run_details(uuid, timestamptz, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.garmin_save_run_extras(uuid, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.garmin_save_run_details(uuid, timestamptz, jsonb) TO service_role;

-- ── 4. Quem pode ver ────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.garmin_user_can_view(_viewer uuid, _athlete uuid, _purpose text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN _purpose = 'activity_details' THEN COALESCE(
    _viewer = _athlete
    OR (
      public.garmin_user_can_view(_viewer, _athlete, 'activities')
      AND EXISTS (
        SELECT 1
        FROM public.students s
        JOIN public.garmin_company_authorizations ga
          ON ga.user_id = s.user_id AND ga.company_id = s.company_id
         AND ga.purpose = 'details' AND ga.revoked_at IS NULL
        JOIN public.garmin_consents gc
          ON gc.user_id = s.user_id AND gc.purpose = 'activity_details' AND gc.revoked_at IS NULL
        WHERE s.user_id = _athlete)
    ), false)
  ELSE COALESCE(_purpose IN ('activities', 'health'), false) AND COALESCE(
    _viewer = _athlete
    OR EXISTS (
      SELECT 1
      FROM public.students s
      JOIN public.company_members cm ON cm.company_id = s.company_id AND cm.user_id = _viewer
      JOIN public.garmin_company_authorizations ga
        ON ga.user_id = s.user_id AND ga.company_id = s.company_id
       AND ga.purpose = 'data' AND ga.revoked_at IS NULL
      JOIN public.garmin_consents gc
        ON gc.user_id = s.user_id AND gc.purpose = _purpose AND gc.revoked_at IS NULL
      WHERE s.user_id = _athlete
        AND public.company_access_active(s.company_id)
        AND (cm.role IN ('owner', 'admin') OR cm.can_manage_training OR s.coach_id = _viewer)
    ), false)
  END
$$;

-- ── 5. Retirou a autorização: apaga ─────────────────────────────────────────
CREATE FUNCTION public.garmin_forget_run_details() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM public.garmin_run_details WHERE user_id = NEW.user_id;
  UPDATE public.garmin_activities SET
    max_heart_rate = NULL, max_speed = NULL, avg_cadence = NULL, max_cadence = NULL,
    elevation_gain = NULL, elevation_loss = NULL, calories = NULL, steps = NULL, device_name = NULL
  WHERE user_id = NEW.user_id;
  UPDATE public.garmin_company_authorizations SET revoked_at = GREATEST(now(), granted_at)
   WHERE user_id = NEW.user_id AND purpose = 'details' AND revoked_at IS NULL;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.garmin_forget_run_details() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER garmin_consents_forget_run_details AFTER UPDATE OF revoked_at ON public.garmin_consents
  FOR EACH ROW WHEN (NEW.purpose = 'activity_details' AND OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL)
  EXECUTE FUNCTION public.garmin_forget_run_details();

-- Sem as corridas não há detalhes: retirar uma retira a outra.
CREATE OR REPLACE FUNCTION public.garmin_forget_activities() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.garmin_consents SET revoked_at = GREATEST(now(), granted_at)
   WHERE user_id = NEW.user_id AND purpose = 'activity_details' AND revoked_at IS NULL;
  DELETE FROM public.garmin_activities WHERE user_id = NEW.user_id;
  RETURN NULL;
END $$;
