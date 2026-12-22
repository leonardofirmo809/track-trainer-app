-- Integração Garmin Connect — ciclo de vida da conexão: desconectar, motivo do
-- encerramento e auditoria. Aditiva: só toca em objetos garmin_*.

-- ── 1. Encerramento ─────────────────────────────────────────────────────────
ALTER TABLE public.garmin_connections
  -- Preenchida = o atleta pediu para sair e falta a Garmin confirmar.
  ADD COLUMN disconnect_requested_at timestamptz,
  ADD COLUMN disconnect_reason text
    CHECK (disconnect_reason IN ('athlete', 'garmin', 'token_invalid', 'token_expired'));

-- ── 2. Auditoria ────────────────────────────────────────────────────────────
-- Só colunas fechadas, sem texto livre nem jsonb: não há onde um token, código
-- ou resposta da Garmin possa ser gravado por engano.
CREATE TABLE public.garmin_audit_events (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  event       text        NOT NULL CHECK (event IN (
                'consent_granted', 'consent_revoked', 'connected', 'account_in_use',
                'refreshed', 'refresh_failed', 'disconnect_requested', 'revoke_failed',
                'disconnected', 'permissions_changed', 'permissions_check_failed')),
  source      text        NOT NULL CHECK (source IN ('athlete', 'garmin', 'system')),
  purpose     text        CHECK (purpose IN ('activities', 'health', 'workouts', 'courses')),
  reason      text        CHECK (reason IN ('athlete', 'garmin', 'token_invalid', 'token_expired')),
  http_status smallint    CHECK (http_status BETWEEN 100 AND 599),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX garmin_audit_events_user_id ON public.garmin_audit_events (user_id, created_at DESC);

ALTER TABLE public.garmin_audit_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.garmin_audit_events FROM PUBLIC, anon, authenticated, service_role;
-- O backend acrescenta e lê; não altera nem apaga.
GRANT SELECT, INSERT ON public.garmin_audit_events TO service_role;

-- ── 3. Parar e encerrar, cada um numa transação só ──────────────────────────
-- Para o uso na hora: suspende e retira consentimentos e autorizações. Os
-- tokens ficam até a Garmin confirmar a revogação, que precisa deles.
CREATE FUNCTION public.garmin_request_disconnect(_user uuid) RETURNS boolean
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  UPDATE public.garmin_connections
     SET status = 'suspended', disconnect_requested_at = COALESCE(disconnect_requested_at, now())
   WHERE user_id = _user AND status <> 'disconnected';
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.garmin_consents SET revoked_at = GREATEST(now(), granted_at)
   WHERE user_id = _user AND revoked_at IS NULL;
  UPDATE public.garmin_company_authorizations SET revoked_at = GREATEST(now(), granted_at)
   WHERE user_id = _user AND revoked_at IS NULL;
  RETURN true;
END $$;

-- Encerra e apaga os tokens. _expected_refresh evita derrubar uma conexão nova
-- quando a falha era de um token antigo; NULL encerra a atual.
CREATE FUNCTION public.garmin_finish_disconnect(_user uuid, _reason text, _expected_refresh text)
RETURNS boolean
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  UPDATE public.garmin_connections
     SET status = 'disconnected', disconnected_at = now(), disconnect_reason = _reason,
         access_token_enc = NULL, refresh_token_enc = NULL,
         access_expires_at = NULL, refresh_expires_at = NULL,
         permissions = '{}', refresh_lock_until = NULL, disconnect_requested_at = NULL
   WHERE user_id = _user AND status <> 'disconnected'
     AND (_expected_refresh IS NULL OR refresh_token_enc = _expected_refresh);
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.garmin_consents SET revoked_at = GREATEST(now(), granted_at)
   WHERE user_id = _user AND revoked_at IS NULL;
  UPDATE public.garmin_company_authorizations SET revoked_at = GREATEST(now(), granted_at)
   WHERE user_id = _user AND revoked_at IS NULL;
  RETURN true;
END $$;

REVOKE ALL ON FUNCTION public.garmin_request_disconnect(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.garmin_finish_disconnect(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.garmin_request_disconnect(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.garmin_finish_disconnect(uuid, text, text) TO service_role;
