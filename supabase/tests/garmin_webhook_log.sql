-- Continua a transação de garmin_run_details.sql (pg_temp.*).
SELECT pg_temp.ok(pg_temp.run_as('service_role', NULL, 'WITH x AS (INSERT INTO public.garmin_webhook_log (kind, status, duration_ms) VALUES (''activity-details'', 200, 12) RETURNING 1) SELECT count(*) FROM x') = '1', 'avisos: o backend registra');
SELECT pg_temp.ok(pg_temp.run_as('service_role', NULL, 'WITH x AS (DELETE FROM public.garmin_webhook_log RETURNING 1) SELECT count(*) >= 0 FROM x') IN ('true', 't'), 'avisos: o backend limpa os antigos');
SELECT pg_temp.ok(pg_temp.run_as(r, pg_temp.w('detalhista'), 'SELECT count(*) FROM public.garmin_webhook_log') = 'erro:42501', 'avisos: ' || r || ' não lê o registro')
FROM unnest(ARRAY['anon', 'authenticated']) r;
