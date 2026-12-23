-- Convite para o aluno criar o próprio acesso, já ligado à ficha que o treinador
-- cadastrou; e corridas recentes dos alunos para o treinador.
-- Aditiva: não altera dados nem regras existentes.

-- Um convite por aluno: gerar outro invalida o anterior. O token só existe no
-- link; aqui fica o hash.
CREATE TABLE public.student_invites (
  student_id uuid        PRIMARY KEY REFERENCES public.students(id) ON DELETE CASCADE,
  token_hash text        NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '14 days'
);
CREATE INDEX student_invites_created_by ON public.student_invites (created_by);
ALTER TABLE public.student_invites ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.student_invites FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.student_invites TO service_role;

-- Por que esta conta não pode assumir a ficha, ou NULL se pode.
CREATE FUNCTION public.student_invite_account_problem(_user uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user AND role IN ('coach', 'admin'))
      OR EXISTS (SELECT 1 FROM public.company_members WHERE user_id = _user)
      THEN 'staff_account'
    WHEN EXISTS (SELECT 1 FROM public.students WHERE user_id = _user) THEN 'has_own_record'
  END
$$;

-- Quem chama já conferiu se _by pode convidar este aluno.
CREATE FUNCTION public.create_student_invite(_student uuid, _token_hash text, _by uuid)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE _s record; _account uuid; _problem text;
BEGIN
  SELECT user_id, lower(btrim(email)) AS email INTO _s FROM public.students WHERE id = _student FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF _s.user_id IS NOT NULL THEN RETURN 'has_login'; END IF;
  IF COALESCE(_s.email, '') = '' THEN RETURN 'no_email'; END IF;
  SELECT id INTO _account FROM auth.users WHERE lower(email) = _s.email;
  IF _account IS NOT NULL THEN
    _problem := public.student_invite_account_problem(_account);
    IF _problem IS NOT NULL THEN RETURN _problem; END IF;
  END IF;
  INSERT INTO public.student_invites (student_id, token_hash, created_by)
  VALUES (_student, _token_hash, _by)
  ON CONFLICT (student_id) DO UPDATE SET token_hash = EXCLUDED.token_hash,
    created_by = EXCLUDED.created_by, created_at = now(), expires_at = EXCLUDED.expires_at;
  RETURN 'ok';
END $$;

CREATE FUNCTION public.get_student_invite(_token_hash text)
RETURNS TABLE (email text, full_name text, company_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT lower(btrim(s.email)), s.full_name, c.name
  FROM public.student_invites i
  JOIN public.students s ON s.id = i.student_id
  LEFT JOIN public.companies c ON c.id = s.company_id
  WHERE i.token_hash = _token_hash AND i.expires_at > now()
    AND s.user_id IS NULL AND COALESCE(btrim(s.email), '') <> ''
$$;

-- Liga a conta à ficha. O e-mail da conta precisa ser o da ficha: um link
-- encaminhado não serve para outra pessoa.
CREATE FUNCTION public.accept_student_invite(_token_hash text, _user uuid)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE _s record; _problem text;
BEGIN
  SELECT s.id, s.full_name, s.target_distance, lower(btrim(s.email)) AS email INTO _s
  FROM public.student_invites i JOIN public.students s ON s.id = i.student_id
  WHERE i.token_hash = _token_hash AND i.expires_at > now() AND s.user_id IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'invalid'; END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = _user AND lower(u.email) = _s.email
                   AND u.email_confirmed_at IS NOT NULL) THEN
    RETURN 'other_email';
  END IF;
  _problem := public.student_invite_account_problem(_user);
  IF _problem IS NOT NULL THEN RETURN _problem; END IF;

  UPDATE public.students SET user_id = _user WHERE id = _s.id;
  INSERT INTO public.user_roles (user_id, role) VALUES (_user, 'runner') ON CONFLICT DO NOTHING;
  -- O treinador já definiu avaliação e objetivo: o questionário não se aplica.
  INSERT INTO public.profiles (id, full_name) VALUES (_user, _s.full_name) ON CONFLICT (id) DO NOTHING;
  UPDATE public.profiles SET full_name = COALESCE(NULLIF(full_name, ''), _s.full_name),
    onboarding_completed = true, runner_onboarding_completed = true WHERE id = _user;
  DELETE FROM public.student_invites WHERE student_id = _s.id;
  RETURN 'ok';
END $$;

-- Corridas dos alunos que autorizaram este treinador a ver.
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

REVOKE ALL ON FUNCTION public.student_invite_account_problem(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_student_invite(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_student_invite(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.accept_student_invite(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.garmin_recent_runs(uuid, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_student_invite(uuid, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_student_invite(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.accept_student_invite(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.garmin_recent_runs(uuid, date) TO service_role;
