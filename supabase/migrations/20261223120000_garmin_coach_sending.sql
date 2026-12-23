-- Integração Garmin Connect — envio de treinos pela assessoria e registro do que
-- já foi enviado. Só toca em objetos garmin_*.

-- ── 1. Autorização da assessoria, por finalidade ────────────────────────────
-- 'data' = ver dados da Garmin (o que a tabela já significava);
-- 'workouts' = enviar treinos. Uma nunca implica a outra. Desconectar a Garmin
-- já retira as duas (garmin_request_disconnect e garmin_finish_disconnect).
ALTER TABLE public.garmin_company_authorizations
  ADD COLUMN purpose text NOT NULL DEFAULT 'data' CHECK (purpose IN ('data', 'workouts'));
DROP INDEX public.garmin_company_authorizations_one_active;
CREATE UNIQUE INDEX garmin_company_authorizations_one_active
  ON public.garmin_company_authorizations (user_id, purpose) WHERE revoked_at IS NULL;

CREATE OR REPLACE FUNCTION public.garmin_user_can_view(_viewer uuid, _athlete uuid, _purpose text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT COALESCE(_purpose IN ('activities', 'health'), false) AND COALESCE(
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
$$;

-- Quem pode enviar treinos ao Garmin do atleta: ele mesmo ou a assessoria ATUAL,
-- autorizada por ele. Admin global não entra. O consentimento e a conexão são
-- conferidos a cada envio pelo backend (withGarminSync).
CREATE FUNCTION public.garmin_user_can_send(_sender uuid, _athlete uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT COALESCE(
    _sender = _athlete
    OR EXISTS (
      SELECT 1
      FROM public.students s
      JOIN public.company_members cm ON cm.company_id = s.company_id AND cm.user_id = _sender
      JOIN public.garmin_company_authorizations ga
        ON ga.user_id = s.user_id AND ga.company_id = s.company_id
       AND ga.purpose = 'workouts' AND ga.revoked_at IS NULL
      WHERE s.user_id = _athlete
        AND public.company_access_active(s.company_id)
        AND (cm.role IN ('owner', 'admin') OR cm.can_manage_training OR s.coach_id = _sender)
    ), false)
$$;
REVOKE ALL ON FUNCTION public.garmin_user_can_send(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.garmin_user_can_send(uuid, uuid) TO service_role;

-- ── 2. Treinos enviados ─────────────────────────────────────────────────────
CREATE TABLE public.garmin_workout_sends (
  user_id           uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  workout_date      date        NOT NULL,
  -- "<plano>:<código>", ex.: 10km:T02
  workout_key       text        NOT NULL CHECK (workout_key <> '' AND length(workout_key) <= 60),
  -- Resumo do conteúdo: mudou, o treino precisa ser enviado de novo.
  content_hash      text        NOT NULL,
  -- unconfirmed = a Garmin não respondeu; pode ou não ter chegado.
  status            text        NOT NULL CHECK (status IN ('sending', 'sent', 'unconfirmed', 'failed')),
  garmin_workout_id bigint,
  sent_by           uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, workout_date, workout_key)
);
CREATE INDEX garmin_workout_sends_sent_by ON public.garmin_workout_sends (sent_by);
ALTER TABLE public.garmin_workout_sends ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.garmin_workout_sends FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.garmin_workout_sends TO service_role;

-- Reserva o envio: só um por vez consegue. Sem _force, o que já foi enviado
-- igual ou está incerto não é repetido.
CREATE FUNCTION public.garmin_claim_send(
  _user uuid, _date date, _key text, _hash text, _by uuid, _force boolean)
RETURNS TABLE (claimed boolean, current_status text, previous_workout_id bigint)
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE _previous bigint;
BEGIN
  INSERT INTO public.garmin_workout_sends AS g
    (user_id, workout_date, workout_key, content_hash, status, sent_by)
  VALUES (_user, _date, _key, _hash, 'sending', _by)
  ON CONFLICT (user_id, workout_date, workout_key) DO UPDATE
     SET content_hash = _hash, status = 'sending', sent_by = _by, updated_at = now()
   WHERE g.status = 'failed'
      OR (g.status = 'sent' AND (g.content_hash <> _hash OR _force))
      OR (g.status = 'unconfirmed' AND _force)
      OR (g.status = 'sending' AND _force AND g.updated_at < now() - interval '2 minutes')
  RETURNING g.garmin_workout_id INTO _previous;
  IF FOUND THEN
    RETURN QUERY SELECT true, 'sending'::text, _previous;
  ELSE
    RETURN QUERY SELECT false, g.status, g.garmin_workout_id FROM public.garmin_workout_sends g
      WHERE g.user_id = _user AND g.workout_date = _date AND g.workout_key = _key;
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.garmin_claim_send(uuid, date, text, text, uuid, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.garmin_claim_send(uuid, date, text, text, uuid, boolean)
  TO service_role;

-- Ao desconectar, o registro perde o sentido: a próxima conta pode ser outra.
CREATE FUNCTION public.garmin_forget_sends() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM public.garmin_workout_sends WHERE user_id = NEW.user_id;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.garmin_forget_sends() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER garmin_connections_forget_sends AFTER UPDATE OF status ON public.garmin_connections
  FOR EACH ROW WHEN (NEW.status = 'disconnected' AND OLD.status <> 'disconnected')
  EXECUTE FUNCTION public.garmin_forget_sends();
