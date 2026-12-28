-- Continua a transação de garmin_webhook_log.sql (pessoas e pg_temp.*), com um atleta próprio.
INSERT INTO w (name) VALUES ('ligada'), ('treino1'), ('treino2');
INSERT INTO auth.users (id, email, raw_user_meta_data)
VALUES (pg_temp.w('ligada'), 'ligada-' || pg_temp.w('ligada') || '@example.test', '{"signup_type":"runner"}');
INSERT INTO public.students (full_name, user_id, coach_id, company_id)
VALUES ('Ligada', pg_temp.w('ligada'), pg_temp.w('treinador'), pg_temp.w('emp'));
INSERT INTO public.calendar_workouts (id, student_id, workout_date, workout)
SELECT pg_temp.w(t), s.id, '2027-01-04', '{"code":"T1"}' FROM public.students s, unnest(ARRAY['treino1', 'treino2']) t
WHERE s.user_id = pg_temp.w('ligada');
INSERT INTO public.garmin_consents (user_id, purpose, document_version) VALUES (pg_temp.w('ligada'), 'activities', 't');
CREATE FUNCTION pg_temp.lk(_run text, _ref text, _manual boolean) RETURNS boolean LANGUAGE sql AS $$
  SELECT public.garmin_link_run(pg_temp.w('ligada'), _run, _ref, CASE WHEN _ref IS NOT NULL THEN '{"name":"x"}'::jsonb END, NULL, _manual) $$;
CREATE FUNCTION pg_temp.ref(_run text) RETURNS text LANGUAGE sql AS $$
  SELECT COALESCE(max(workout_ref), 'nenhum') || ':' || count(*) FROM public.garmin_run_links WHERE user_id = pg_temp.w('ligada') AND summary_id = _run $$;
CREATE FUNCTION pg_temp.sv(_run text) RETURNS boolean LANGUAGE sql AS $$
  SELECT public.garmin_save_activity(pg_temp.w('ligada'), _run, 'RUNNING', '2027-01-04T10:00Z', '2027-01-04', 1800, 5000, NULL, false, -10800) $$;
SELECT pg_temp.sv('a'), pg_temp.sv('b');
SELECT pg_temp.ok((SELECT utc_offset_seconds = -10800 FROM public.garmin_activities WHERE user_id = pg_temp.w('ligada') AND summary_id = 'a'), 'vínculos: o fuso do relógio é guardado');
SELECT pg_temp.ok(pg_temp.lk('a', 'cal:' || pg_temp.w('treino1'), false), 'vínculos: o automático grava');
SELECT pg_temp.ok(NOT pg_temp.lk('a', 'cal:' || pg_temp.w('treino2'), false) AND pg_temp.ref('a') = 'cal:' || pg_temp.w('treino1') || ':1', 'vínculos: o automático não troca o que existe');
SELECT pg_temp.ok(NOT pg_temp.lk('b', 'cal:' || pg_temp.w('treino1'), false), 'vínculos: um treino não recebe duas corridas');
SELECT pg_temp.ok(pg_temp.lk('a', 'cal:' || pg_temp.w('treino2'), true), 'vínculos: a pessoa pode trocar');
SELECT pg_temp.ok(pg_temp.lk('b', 'cal:' || pg_temp.w('treino2'), true) = false AND pg_temp.lk('b', 'plan:10km:2027-01-04:T01', true), 'vínculos: treino da planilha');
SELECT pg_temp.sv('a');
SELECT pg_temp.ok(pg_temp.ref('a') = 'cal:' || pg_temp.w('treino2') || ':1' AND (SELECT count(*) = 2 FROM public.garmin_activities WHERE user_id = pg_temp.w('ligada')), 'vínculos: aviso repetido não duplica nem desfaz');
UPDATE public.calendar_workouts SET workout_date = '2027-01-06' WHERE id = pg_temp.w('treino2');
SELECT pg_temp.ok(pg_temp.ref('a') = 'cal:' || pg_temp.w('treino2') || ':1' AND (SELECT local_date = '2027-01-04' FROM public.garmin_activities WHERE user_id = pg_temp.w('ligada') AND summary_id = 'a'), 'vínculos: mover o treino não muda a corrida');
DELETE FROM public.calendar_workouts WHERE id = pg_temp.w('treino2');
SELECT pg_temp.ok(pg_temp.ref('a') = 'nenhum:0' AND EXISTS (SELECT 1 FROM public.garmin_activities WHERE user_id = pg_temp.w('ligada') AND summary_id = 'a'), 'vínculos: excluir o treino mantém a corrida');
SELECT pg_temp.ok(pg_temp.lk('a', NULL, true) AND NOT pg_temp.lk('a', 'cal:' || pg_temp.w('treino1'), false), 'vínculos: "nenhum treino" é respeitado');
SELECT pg_temp.ok(NOT pg_temp.lk('inexistente', NULL, true), 'vínculos: corrida apagada não quebra');
SELECT pg_temp.ok(pg_temp.run_as(r, pg_temp.w('ligada'), 'SELECT count(*) FROM public.garmin_run_links') = 'erro:42501', 'vínculos: ' || r || ' não lê a tabela direto')
FROM unnest(ARRAY['anon', 'authenticated']) r;
SELECT pg_temp.ok(pg_temp.run_as('service_role', NULL, format('SELECT public.garmin_link_run(%L, ''a'', NULL, NULL, NULL, true)', pg_temp.w('ligada'))) IN ('true', 't'), 'vínculos: o backend consegue gravar');
UPDATE public.garmin_consents SET revoked_at = GREATEST(now(), granted_at) WHERE user_id = pg_temp.w('ligada') AND revoked_at IS NULL;
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.garmin_run_links WHERE user_id = pg_temp.w('ligada')) AND EXISTS (SELECT 1 FROM public.calendar_workouts WHERE id = pg_temp.w('treino1')), 'vínculos: retirar o consentimento apaga o vínculo e mantém o treino');
