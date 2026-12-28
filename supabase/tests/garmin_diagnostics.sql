-- Continua a transação de garmin_webhook_log.sql (pessoas e pg_temp.*).
CREATE FUNCTION pg_temp.attempt(_result text, _step text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.run_as('service_role', NULL, format(
    'WITH x AS (INSERT INTO public.garmin_send_log (user_id, workout_date, workout_key, operation, result, step, duration_ms)
     VALUES (%L, ''2026-12-28'', ''10km:T1'', ''send'', %L, %L, 5) RETURNING 1) SELECT count(*) FROM x',
    pg_temp.w('atleta'), _result, _step)) $$;
SELECT pg_temp.ok(pg_temp.attempt('accepted', NULL) = '1' AND pg_temp.attempt('failed', 'schedule') = '1', 'diagnóstico: o backend registra tentativas');
SELECT pg_temp.ok(pg_temp.attempt('failed', NULL) = 'erro:23514' AND pg_temp.attempt('accepted', 'token') = 'erro:23514', 'diagnóstico: falha exige a etapa, sucesso não tem');
SELECT pg_temp.ok(pg_temp.run_as('service_role', NULL, 'WITH x AS (INSERT INTO public.garmin_webhook_log (kind, status, duration_ms, handled, skipped) VALUES (''activities'', 200, 12, 1, ''{"not_allowed": 2}'') RETURNING 1) SELECT count(*) FROM x') = '1', 'diagnóstico: aviso com motivos');
SELECT pg_temp.ok(pg_temp.run_as('service_role', NULL, 'WITH x AS (INSERT INTO public.garmin_webhook_log (kind, status, duration_ms) VALUES (''activities'', 200, 12) RETURNING 1) SELECT count(*) FROM x') = '1', 'diagnóstico: a versão anterior do app continua registrando');
SELECT pg_temp.ok(pg_temp.run_as('service_role', NULL, 'UPDATE public.garmin_send_log SET result = ''failed''') = 'erro:42501', 'diagnóstico: o histórico não é alterado');
SELECT pg_temp.ok(pg_temp.run_as(r, pg_temp.w('atleta'), 'SELECT count(*) FROM public.garmin_send_log') = 'erro:42501', 'diagnóstico: ' || r || ' não lê as tentativas')
FROM unnest(ARRAY['anon', 'authenticated']) r;
SELECT pg_temp.ok(pg_temp.run_as('service_role', NULL, 'WITH x AS (DELETE FROM public.garmin_send_log RETURNING 1) SELECT count(*) >= 2 FROM x') IN ('true', 't'), 'diagnóstico: o backend limpa as antigas');
