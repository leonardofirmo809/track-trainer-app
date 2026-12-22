-- Integração Garmin Connect — Fase 1 (base). Migration puramente aditiva:
-- só cria tabelas/funções garmin_*; não altera students, companies nem as
-- tabelas do Strava. Nada no app usa estas tabelas ainda.
--
-- Tabelas de atividades, saúde e webhooks ficam para as fases seguintes,
-- quando os formatos forem confirmados na documentação da Garmin.
--
-- ATENÇÃO aos REVOKE: 20260805090000 concede SELECT/INSERT/UPDATE/DELETE
-- por padrão a anon/authenticated em toda tabela nova. Aqui isso é retirado,
-- para que RLS não seja a única barreira diante de tokens.

-- ── 1. Conexões (tokens cifrados pela aplicação) ────────────────────────────
CREATE TABLE public.garmin_connections (
  id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid        NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  garmin_user_id     text        NOT NULL CHECK (garmin_user_id <> ''),
  status             text        NOT NULL DEFAULT 'connected'
                                 CHECK (status IN ('connected', 'suspended', 'disconnected')),
  -- Formato "v<versão da chave>.<iv>.<cifra>" (garmin-crypto.server.ts). O
  -- CHECK impede que um token em texto puro seja gravado por engano.
  access_token_enc   text        CHECK (access_token_enc  ~ '^v[0-9]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
  refresh_token_enc  text        CHECK (refresh_token_enc ~ '^v[0-9]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
  access_expires_at  timestamptz,
  refresh_expires_at timestamptz,
  permissions        text[]      NOT NULL DEFAULT '{}',
  -- Trava de renovação: a Garmin troca o refresh token a cada uso.
  refresh_lock_until timestamptz,
  connected_at       timestamptz NOT NULL DEFAULT now(),
  disconnected_at    timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT garmin_connections_tokens_match_status CHECK (
    CASE WHEN status = 'disconnected'
      THEN access_token_enc IS NULL AND refresh_token_enc IS NULL AND disconnected_at IS NOT NULL
      ELSE access_token_enc IS NOT NULL AND refresh_token_enc IS NOT NULL
    END
  )
);

-- Uma conta Garmin só pode estar ligada a um atleta por vez.
CREATE UNIQUE INDEX garmin_connections_active_garmin_user
  ON public.garmin_connections (garmin_user_id) WHERE status <> 'disconnected';

CREATE TRIGGER garmin_connections_updated_at BEFORE UPDATE ON public.garmin_connections
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.garmin_connections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.garmin_connections FROM PUBLIC, anon, authenticated;

-- ── 2. Estados OAuth (uso único, 10 minutos) ────────────────────────────────
CREATE TABLE public.garmin_oauth_states (
  state_hash        text        PRIMARY KEY CHECK (state_hash ~ '^[0-9a-f]{64}$'),
  browser_hash      text        NOT NULL CHECK (browser_hash ~ '^[0-9a-f]{64}$'),
  user_id           uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  code_verifier_enc text        NOT NULL CHECK (code_verifier_enc ~ '^v[0-9]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
  created_at        timestamptz NOT NULL DEFAULT now(),
  expires_at        timestamptz NOT NULL DEFAULT now() + interval '10 minutes'
);
CREATE INDEX garmin_oauth_states_expires_at ON public.garmin_oauth_states (expires_at);
CREATE INDEX garmin_oauth_states_user_id ON public.garmin_oauth_states (user_id);

ALTER TABLE public.garmin_oauth_states ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.garmin_oauth_states FROM PUBLIC, anon, authenticated;

-- ── 3. Consentimentos por finalidade (histórico preservado) ─────────────────
CREATE TABLE public.garmin_consents (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  purpose          text        NOT NULL CHECK (purpose IN ('activities', 'health', 'workouts', 'courses')),
  document_version text        NOT NULL CHECK (document_version <> ''),
  granted_by       text        NOT NULL DEFAULT 'athlete' CHECK (granted_by IN ('athlete', 'guardian')),
  guardian_name    text,
  granted_at       timestamptz NOT NULL DEFAULT now(),
  revoked_at       timestamptz CHECK (revoked_at >= granted_at),
  CONSTRAINT garmin_consents_guardian_name CHECK (
    (granted_by = 'guardian') = (COALESCE(btrim(guardian_name), '') <> '')
  )
);
CREATE UNIQUE INDEX garmin_consents_one_active
  ON public.garmin_consents (user_id, purpose) WHERE revoked_at IS NULL;
CREATE INDEX garmin_consents_user_id ON public.garmin_consents (user_id);

ALTER TABLE public.garmin_consents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.garmin_consents FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.garmin_consents TO authenticated;
CREATE POLICY "athlete sees own garmin consents"
  ON public.garmin_consents FOR SELECT TO authenticated USING (user_id = auth.uid());

-- ── 4. Autorização do atleta por assessoria ─────────────────────────────────
CREATE TABLE public.garmin_company_authorizations (
  id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  company_id uuid        NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz CHECK (revoked_at >= granted_at)
);
CREATE UNIQUE INDEX garmin_company_authorizations_one_active
  ON public.garmin_company_authorizations (user_id) WHERE revoked_at IS NULL;
CREATE INDEX garmin_company_authorizations_user_id ON public.garmin_company_authorizations (user_id);
CREATE INDEX garmin_company_authorizations_company_id ON public.garmin_company_authorizations (company_id);

ALTER TABLE public.garmin_company_authorizations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.garmin_company_authorizations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.garmin_company_authorizations TO authenticated;
CREATE POLICY "athlete sees own garmin company authorizations"
  ON public.garmin_company_authorizations FOR SELECT TO authenticated USING (user_id = auth.uid());

-- ── 5. Regra única de leitura de dados Garmin ───────────────────────────────
-- Mais restrita que assertCanManageStudentTraining, de propósito:
--   * admin global NÃO tem acesso por ser admin;
--   * students.coach_id sozinho não basta: precisa ser membro da assessoria
--     ATUAL do atleta (cobre treinador original após transferência);
--   * assessoria ativa e não vencida, autorizada pelo atleta;
--   * consentimento ativo para a finalidade.
-- Aluno sem assessoria: só o próprio atleta vê.
CREATE FUNCTION public.garmin_user_can_view(_viewer uuid, _athlete uuid, _purpose text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT COALESCE(_purpose IN ('activities', 'health'), false) AND COALESCE(
    _viewer = _athlete
    OR EXISTS (
      SELECT 1
      FROM public.students s
      JOIN public.company_members cm ON cm.company_id = s.company_id AND cm.user_id = _viewer
      JOIN public.garmin_company_authorizations ga
        ON ga.user_id = s.user_id AND ga.company_id = s.company_id AND ga.revoked_at IS NULL
      JOIN public.garmin_consents gc
        ON gc.user_id = s.user_id AND gc.purpose = _purpose AND gc.revoked_at IS NULL
      WHERE s.user_id = _athlete
        AND public.company_access_active(s.company_id)
        AND (cm.role IN ('owner', 'admin') OR cm.can_manage_training OR s.coach_id = _viewer)
    ), false)
$$;
-- Recebe o visualizador como parâmetro: só o backend pode chamar.
REVOKE ALL ON FUNCTION public.garmin_user_can_view(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.garmin_user_can_view(uuid, uuid, text) TO service_role;

-- Versão para policies RLS das próximas fases: sempre o usuário da sessão.
CREATE FUNCTION public.garmin_can_view(_athlete uuid, _purpose text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT public.garmin_user_can_view(auth.uid(), _athlete, _purpose)
$$;
REVOKE ALL ON FUNCTION public.garmin_can_view(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.garmin_can_view(uuid, text) TO authenticated, service_role;
