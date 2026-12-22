-- Integração Garmin Connect — registra em que etapa uma conexão falhou.
-- Aditiva: só toca em garmin_audit_events e continua sem texto livre.
ALTER TABLE public.garmin_audit_events
  ADD COLUMN step text CHECK (step IN ('token', 'id', 'permissions', 'save')),
  DROP CONSTRAINT garmin_audit_events_event_check,
  ADD CONSTRAINT garmin_audit_events_event_check CHECK (event IN (
    'consent_granted', 'consent_revoked', 'connected', 'account_in_use', 'connect_failed',
    'refreshed', 'refresh_failed', 'disconnect_requested', 'revoke_failed',
    'disconnected', 'permissions_changed', 'permissions_check_failed'));
