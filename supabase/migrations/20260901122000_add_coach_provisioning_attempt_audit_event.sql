-- Novo event_type único para o fluxo de provisionamento de treinadores.
-- Isolada em sua própria migration porque um valor de enum recém-adicionado
-- não pode ser usado na mesma transação em que foi criado (mesma restrição
-- já documentada em 20260825120000_add_user_email_confirmed_manual_audit_event.sql).
--
-- Deliberadamente um único event_type, não quatro: "tentativa", "concluído",
-- "falha" e "reparo" são todos distinguíveis via admin_audit_log.metadata
-- (campos operation/status/step) em vez de crescer o enum público. Ver
-- src/lib/coach-provisioning.ts para o formato exato do metadata gravado.
ALTER TYPE public.audit_event ADD VALUE IF NOT EXISTS 'coach_provisioning_attempt';
