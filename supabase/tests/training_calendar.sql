-- Calendário de treinos. Roda numa transação que termina em ROLLBACK
-- (scripts/verify-training-calendar.mjs).
CREATE FUNCTION pg_temp.ok(_pass boolean, _name text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN RAISE NOTICE '% %', CASE WHEN _pass IS TRUE THEN 'PASS' ELSE 'FAIL' END, _name; END $$;
CREATE FUNCTION pg_temp.fails(_sql text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN EXECUTE _sql; RETURN NULL; EXCEPTION WHEN OTHERS THEN RETURN SQLSTATE; END $$;
CREATE TEMP TABLE w (name text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid());
CREATE FUNCTION pg_temp.w(_n text) RETURNS uuid LANGUAGE sql AS $$ SELECT id FROM w WHERE name = _n $$;
INSERT INTO w (name) VALUES ('ana'), ('bia'), ('a1'), ('a2'), ('a3'), ('b1');
INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
  (pg_temp.w('ana'), 'cal-ana@example.test', '{"signup_type":"runner"}'), (pg_temp.w('bia'), 'cal-bia@example.test', '{"signup_type":"runner"}');
INSERT INTO public.students (id, user_id, full_name) VALUES
  (pg_temp.w('ana'), pg_temp.w('ana'), 'Ana'), (pg_temp.w('bia'), pg_temp.w('bia'), 'Bia');

INSERT INTO public.calendar_workouts (id, student_id, workout_date, workout, source, position) VALUES
  (pg_temp.w('a1'), pg_temp.w('ana'), '2027-01-04', '{"code":"T1"}', '10km:1:1:2027-01-04:1:T1', 1),
  (pg_temp.w('a2'), pg_temp.w('ana'), '2027-01-04', '{"code":"T2"}', NULL, 2),
  (pg_temp.w('a3'), pg_temp.w('ana'), '2027-02-10', '{"code":"T3"}', NULL, 1),
  (pg_temp.w('b1'), pg_temp.w('bia'), '2027-02-10', '{"code":"T1"}', '10km:1:1:2027-01-04:1:T1', 7);
SELECT pg_temp.ok(true, 'vários treinos no mesmo dia e a mesma planilha em dois atletas');
SELECT pg_temp.ok(pg_temp.fails(format($q$INSERT INTO public.calendar_workouts (student_id, workout_date, workout, source)
  VALUES (%L, '2027-01-09', '{}', '10km:1:1:2027-01-04:1:T1')$q$, pg_temp.w('ana'))) = '23505', 'a mesma aplicação não duplica treino, nem depois de movido');
SELECT pg_temp.ok(pg_temp.fails(format($q$INSERT INTO public.calendar_workouts (student_id, workout_date, workout)
  VALUES (%L, '2027-01-09', '[]')$q$, pg_temp.w('ana'))) = '23514', 'treino fora do formato é recusado');

CREATE TEMP TABLE seen AS SELECT updated_at AS v FROM public.calendar_workouts WHERE id = pg_temp.w('a1');
SELECT pg_temp.ok(public.calendar_move_workout(pg_temp.w('bia'), pg_temp.w('a1'), (SELECT v FROM seen), '2027-02-10', '{}', false) IS NULL,
  'treino de um atleta não se move pelo id de outro');
SELECT pg_temp.ok(public.calendar_move_workout(pg_temp.w('ana'), pg_temp.w('a1'), (SELECT v FROM seen), '2027-02-10',
  ARRAY[pg_temp.w('a1'), pg_temp.w('b1'), pg_temp.w('a3')], false) IS NOT NULL, 'move para outro mês');
SELECT pg_temp.ok((SELECT string_agg(workout->>'code', ',' ORDER BY position) = 'T1,T3' FROM public.calendar_workouts
  WHERE student_id = pg_temp.w('ana') AND workout_date = '2027-02-10'), 'fica na ordem pedida');
SELECT pg_temp.ok((SELECT position = 7 AND workout_date = '2027-02-10' FROM public.calendar_workouts WHERE id = pg_temp.w('b1')),
  'a ordem não alcança treinos de outro atleta');
SELECT pg_temp.ok((SELECT workout = '{"code":"T1"}' AND student_id = pg_temp.w('ana') AND source IS NOT NULL
  FROM public.calendar_workouts WHERE id = pg_temp.w('a1')), 'conteúdo, atleta e origem preservados');
SELECT pg_temp.ok(public.calendar_move_workout(pg_temp.w('ana'), pg_temp.w('a1'), (SELECT v FROM seen), '2027-01-04', '{}', false) IS NULL
  AND (SELECT workout_date = '2027-02-10' FROM public.calendar_workouts WHERE id = pg_temp.w('a1')), 'tela desatualizada não sobrescreve');

-- a3 está em 10/02: o atleta adianta duas vezes, volta uma e depois volta tudo.
CREATE FUNCTION pg_temp.mv(_d date, _athlete boolean) RETURNS date LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.calendar_move_workout(pg_temp.w('ana'), pg_temp.w('a3'),
    (SELECT updated_at FROM public.calendar_workouts WHERE id = pg_temp.w('a3')), _d, '{}', _athlete);
  RETURN (SELECT advanced_from FROM public.calendar_workouts WHERE id = pg_temp.w('a3'));
END $$;
SELECT pg_temp.ok(pg_temp.mv('2027-02-09', true) = '2027-02-10' AND pg_temp.mv('2027-02-08', true) = '2027-02-10'
  AND pg_temp.mv('2027-02-09', true) = '2027-02-10', 'adiantado pelo atleta guarda o dia original');
SELECT pg_temp.ok(pg_temp.mv('2027-02-10', true) IS NULL, 'de volta ao dia original, esquece');
SELECT pg_temp.ok(pg_temp.mv('2027-02-09', true) IS NOT NULL AND pg_temp.mv('2027-02-08', false) IS NULL, 'quando o treinador move, vale o dia dele');

SELECT pg_temp.ok(NOT EXISTS (
  SELECT 1 FROM unnest(ARRAY['anon', 'authenticated']) r, unnest(ARRAY['calendar_workouts', 'calendar_library']) t,
    unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p
  WHERE has_table_privilege(r, 'public.' || t, p)), 'tabelas fechadas para acesso direto');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated']) r
  WHERE has_function_privilege(r, 'public.calendar_move_workout(uuid,uuid,timestamptz,date,uuid[],boolean)', 'EXECUTE')), 'função fechada para acesso direto');
SELECT pg_temp.ok((SELECT bool_and(relrowsecurity) FROM pg_class WHERE oid IN ('public.calendar_workouts'::regclass, 'public.calendar_library'::regclass)), 'RLS ligado');
DELETE FROM public.students WHERE id = pg_temp.w('ana');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.calendar_workouts WHERE student_id = pg_temp.w('ana'))
  AND EXISTS (SELECT 1 FROM public.calendar_workouts WHERE id = pg_temp.w('b1')), 'excluir o atleta leva só os treinos dele');
SELECT pg_temp.ok(true, 'FIM');
