-- Continua a transação de garmin_run_links.sql (pessoas e pg_temp.*).
CREATE FUNCTION pg_temp.crit(_done int, _min int, _max int, _pace int) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.company_training_criteria (company_id, done_percent, match_min, match_max, pace_tolerance)
  VALUES (pg_temp.w('emp'), _done, _min, _max, _pace)
  ON CONFLICT (company_id) DO UPDATE SET done_percent = EXCLUDED.done_percent;
  RETURN 'ok';
EXCEPTION WHEN check_violation THEN RETURN 'recusado';
END $$;
SELECT pg_temp.crit(90, 60, 140, 10), pg_temp.crit(70, 60, 140, 10);
SELECT pg_temp.ok((SELECT count(*) = 1 AND max(done_percent) = 70 FROM public.company_training_criteria WHERE company_id = pg_temp.w('emp')), 'critérios: uma linha por assessoria');
SELECT pg_temp.ok(pg_temp.crit(d, a, b, p) = 'recusado', 'critérios: fora da faixa é recusado ' || d || '/' || a || '/' || b || '/' || p)
FROM (VALUES (49, 50, 150, 15), (101, 50, 150, 15), (80, 9, 150, 15), (80, 50, 99, 15), (80, 50, 150, 121)) v(d, a, b, p);
SELECT pg_temp.ok(pg_temp.run_as(r, pg_temp.w('treinador'), 'SELECT count(*) FROM public.company_training_criteria') = 'erro:42501', 'critérios: ' || r || ' não lê a tabela direto')
FROM unnest(ARRAY['anon', 'authenticated']) r;
SELECT pg_temp.ok(pg_temp.run_as('service_role', NULL, 'SELECT count(*) >= 1 FROM public.company_training_criteria') IN ('true', 't'), 'critérios: o backend lê');
