-- Continua a transação dos testes anteriores: usa pg_temp.ok, run_as e as pessoas
-- de garmin_coach_sending.sql, com um atleta próprio. Termina em ROLLBACK.
INSERT INTO w (name) VALUES ('corredora');
INSERT INTO auth.users (id, email, raw_user_meta_data)
VALUES (pg_temp.w('corredora'), 'corridas-' || pg_temp.w('corredora') || '@example.test', '{"signup_type":"runner"}');
INSERT INTO public.students (full_name, user_id, coach_id, company_id)
VALUES ('Corredora', pg_temp.w('corredora'), pg_temp.w('treinador'), pg_temp.w('emp'));
CREATE FUNCTION pg_temp.save(_id text, _meters numeric DEFAULT 5000) RETURNS boolean LANGUAGE sql AS $$
  SELECT public.garmin_save_activity(pg_temp.w('corredora'), _id, 'RUNNING', now(), current_date, 1800, _meters, 150::smallint, false) $$;
CREATE FUNCTION pg_temp.runs() RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM public.garmin_activities WHERE user_id = pg_temp.w('corredora') $$;
CREATE FUNCTION pg_temp.coach_sees() RETURNS boolean LANGUAGE sql AS $$
  SELECT public.garmin_user_can_view(pg_temp.w('dono'), pg_temp.w('corredora'), 'activities') $$;

SELECT pg_temp.ok(NOT pg_temp.save('x') AND pg_temp.runs() = 0, 'corridas: sem consentimento não grava');
INSERT INTO public.garmin_consents (user_id, purpose, document_version)
VALUES (pg_temp.w('corredora'), 'workouts', 'teste');
SELECT pg_temp.ok(NOT pg_temp.save('x'), 'corridas: consentir envio de treinos não libera corridas');
INSERT INTO public.garmin_consents (user_id, purpose, document_version)
VALUES (pg_temp.w('corredora'), 'activities', 'teste');
SELECT pg_temp.ok(pg_temp.save('x') AND pg_temp.save('y'), 'corridas: com consentimento grava');
SELECT pg_temp.save('x', 6000);
SELECT pg_temp.ok(pg_temp.runs() = 2 AND (SELECT distance_meters = 6000 FROM public.garmin_activities WHERE user_id = pg_temp.w('corredora') AND summary_id = 'x'), 'corridas: aviso repetido atualiza, não duplica');

INSERT INTO public.garmin_company_authorizations (user_id, company_id, purpose)
VALUES (pg_temp.w('corredora'), pg_temp.w('emp'), 'workouts');
SELECT pg_temp.ok(NOT pg_temp.coach_sees(), 'corridas: permitir envio não mostra corridas');
INSERT INTO public.garmin_company_authorizations (user_id, company_id, purpose)
VALUES (pg_temp.w('corredora'), pg_temp.w('emp'), 'data');
SELECT pg_temp.ok(pg_temp.coach_sees(), 'corridas: assessoria autorizada vê');
SELECT pg_temp.ok(NOT public.garmin_user_can_view(pg_temp.w('dono_b'), pg_temp.w('corredora'), 'activities'), 'corridas: outra assessoria não vê');

SELECT pg_temp.ok(pg_temp.run_as(r, pg_temp.w('corredora'), 'SELECT count(*) FROM public.garmin_activities') = 'erro:42501', 'corridas: ' || r || ' não lê a tabela direto')
FROM unnest(ARRAY['anon', 'authenticated']) r;
SELECT pg_temp.ok(pg_temp.run_as('service_role', NULL, format('SELECT public.garmin_save_activity(%L, ''z'', ''RUNNING'', now(), current_date, 60, NULL, NULL, true)', pg_temp.w('corredora'))) IN ('true', 't'), 'corridas: o backend consegue gravar');

UPDATE public.garmin_consents SET revoked_at = GREATEST(now(), granted_at) WHERE user_id = pg_temp.w('corredora') AND purpose = 'workouts';
SELECT pg_temp.ok(pg_temp.runs() > 0, 'corridas: retirar outra autorização não apaga');
UPDATE public.garmin_consents SET revoked_at = GREATEST(now(), granted_at) WHERE user_id = pg_temp.w('corredora') AND purpose = 'activities' AND revoked_at IS NULL;
SELECT pg_temp.ok(pg_temp.runs() = 0 AND NOT pg_temp.coach_sees() AND NOT pg_temp.save('x'), 'corridas: retirar o consentimento apaga e bloqueia');
SELECT pg_temp.ok(true, 'FIM');
