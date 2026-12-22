-- Executado por scripts/verify-athlete-permissions.mjs dentro de uma transação
-- que SEMPRE termina em ROLLBACK. Todos os dados são fictícios.
CREATE FUNCTION pg_temp.ok(_pass boolean, _name text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN RAISE NOTICE '% %', CASE WHEN _pass IS TRUE THEN 'PASS' ELSE 'FAIL' END, _name; END $$;

CREATE TEMP TABLE u (name text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid());
INSERT INTO u (name) VALUES ('com_treinador'), ('so_assessoria'), ('autonomo'), ('novo'),
  ('coach'), ('dono_a'), ('emp_a'), ('emp_b');
CREATE FUNCTION pg_temp.id(_name text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM u WHERE name = _name $$;

-- Executa como o usuário, desfaz o efeito e devolve o resultado ou "erro:<SQLSTATE>".
CREATE FUNCTION pg_temp.try(_who text, _sql text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE _out text; _uid uuid := pg_temp.id(_who);
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _uid, 'role', 'authenticated')::text, true),
          set_config('request.jwt.claim.sub', _uid::text, true);
  BEGIN
    SET LOCAL ROLE authenticated;
    EXECUTE _sql INTO _out;
    RESET ROLE;
    RAISE EXCEPTION USING ERRCODE = 'UNDO1', MESSAGE = COALESCE(_out, 'null');
  EXCEPTION WHEN OTHERS THEN
    _out := CASE WHEN SQLSTATE = 'UNDO1' THEN SQLERRM ELSE 'erro:' || SQLSTATE END;
  END;
  RESET ROLE;
  RETURN _out;
END $$;
-- Conta as linhas afetadas por um UPDATE/DELETE/INSERT.
CREATE FUNCTION pg_temp.rows(_who text, _dml text) RETURNS text LANGUAGE sql AS
  $$ SELECT pg_temp.try(_who, 'WITH x AS (' || _dml || ' RETURNING 1) SELECT count(*) FROM x') $$;
CREATE FUNCTION pg_temp.blocked(_who text, _dml text) RETURNS boolean LANGUAGE sql AS
  $$ SELECT pg_temp.rows(_who, _dml) IN ('0', 'erro:42501') $$;

INSERT INTO auth.users (id, email, raw_user_meta_data)
  SELECT id, name || '-perm@example.test',
    CASE WHEN name IN ('coach', 'dono_a') THEN '{"created_by_admin": true}'::jsonb ELSE '{"signup_type": "runner"}' END
  FROM u WHERE name NOT LIKE 'emp%';
SELECT set_config('app.company_validity_write_authorized', 'true', true),
       set_config('app.company_plan_write_authorized', 'true', true);
INSERT INTO public.companies (id, name, status, plan, billing_cycle, expires_at)
  SELECT id, name, 'active', (enum_range(NULL::public.company_plan))[1],
         (enum_range(NULL::public.company_billing_cycle))[1], now() + interval '30 days'
  FROM u WHERE name LIKE 'emp%';
DELETE FROM public.company_members WHERE user_id IN (SELECT id FROM u);
INSERT INTO public.company_members (company_id, user_id, role, can_manage_students) VALUES
  (pg_temp.id('emp_a'), pg_temp.id('dono_a'), 'owner', true), (pg_temp.id('emp_a'), pg_temp.id('coach'), 'coach', true);
INSERT INTO public.students (full_name, user_id, coach_id, company_id, notes) VALUES
  ('Com treinador', pg_temp.id('com_treinador'), pg_temp.id('coach'), pg_temp.id('emp_a'), 'nota privada'),
  ('Só assessoria', pg_temp.id('so_assessoria'), NULL, pg_temp.id('emp_a'), 'nota privada'),
  ('Autônomo', pg_temp.id('autonomo'), NULL, NULL, NULL),
  ('Sem login', NULL, pg_temp.id('coach'), pg_temp.id('emp_a'), 'nota privada');
INSERT INTO public.training_plans (student_id, coach_id, plan_type, payload)
  SELECT id, coach_id, '5km', '{}' FROM public.students WHERE user_id IN (SELECT id FROM u);
INSERT INTO public.training_plans (student_id, coach_id, plan_type, payload)
  SELECT id, NULL, '5km', '{}' FROM public.students WHERE user_id = pg_temp.id('com_treinador');

-- ── Atleta vinculado não mexe no cadastro ───────────────────────────────────
SELECT pg_temp.ok(pg_temp.blocked(w, format('UPDATE public.students SET %s WHERE user_id = auth.uid()', c)), format('%s não altera: %s', w, c))
FROM unnest(ARRAY['com_treinador', 'so_assessoria']) w,
     unnest(ARRAY[format('company_id = %L', pg_temp.id('emp_b')), 'company_id = NULL', 'coach_id = NULL', 'user_id = NULL', 'notes = NULL']) c;
SELECT pg_temp.ok(pg_temp.blocked(w, 'DELETE FROM public.students WHERE user_id = auth.uid()'), w || ' não apaga o cadastro')
FROM unnest(ARRAY['com_treinador', 'so_assessoria']) w;
SELECT pg_temp.ok(pg_temp.blocked('novo', format('INSERT INTO public.students (full_name, user_id, company_id) VALUES (''x'', auth.uid(), %L)', pg_temp.id('emp_b'))), 'corredor novo não se cadastra dentro de uma assessoria');
SELECT pg_temp.ok(pg_temp.blocked('autonomo', format('UPDATE public.students SET company_id = %L WHERE user_id = auth.uid()', pg_temp.id('emp_b'))), 'autônomo não entra sozinho em assessoria');

-- ── Planilhas ───────────────────────────────────────────────────────────────
SELECT pg_temp.ok(pg_temp.blocked('com_treinador', q), 'com_treinador: ' || n) FROM (VALUES
  ('não altera nenhum plano', 'UPDATE public.training_plans SET status = ''arquivada'''),
  ('não apaga nenhum plano', 'DELETE FROM public.training_plans'),
  ('não cria plano próprio', 'INSERT INTO public.training_plans (student_id, plan_type, payload) SELECT id, ''5km'', ''{}'' FROM public.students WHERE user_id = auth.uid()')) t(n, q);
SELECT pg_temp.ok(pg_temp.try('com_treinador', 'SELECT count(*) FROM public.training_plans') = '2', 'com_treinador continua vendo os planos');

-- ── Observações ─────────────────────────────────────────────────────────────
SELECT pg_temp.ok(pg_temp.try(w, 'SELECT max(notes) FROM public.students') = 'erro:42501', w || ' não lê observações pela API')
FROM unnest(ARRAY['com_treinador', 'so_assessoria', 'coach']) w;
SELECT pg_temp.ok(pg_temp.try('com_treinador', 'SELECT full_name FROM public.students') = 'Com treinador', 'atleta lê o restante do próprio cadastro');
SET LOCAL ROLE service_role;
SELECT count(*) = 3 AS notes_ok FROM public.students WHERE notes = 'nota privada' AND full_name IN ('Com treinador', 'Só assessoria', 'Sem login') \gset
RESET ROLE;
SELECT pg_temp.ok(:'notes_ok', 'backend continua lendo as observações');
SELECT pg_temp.ok(NOT EXISTS (
  SELECT 1 FROM pg_attribute WHERE attrelid = 'public.students'::regclass AND attnum > 0 AND NOT attisdropped
    AND attname <> 'notes' AND NOT has_column_privilege('authenticated', attrelid, attnum, 'SELECT')), 'só notes ficou fora da leitura');

-- ── Fluxos que devem continuar iguais ───────────────────────────────────────
SELECT pg_temp.ok(pg_temp.rows(w, q) = '1', w || ': ' || n) FROM (VALUES
  ('autonomo', 'edita o próprio cadastro', 'UPDATE public.students SET full_name = ''Novo nome'' WHERE user_id = auth.uid()'),
  ('autonomo', 'apaga o próprio cadastro', 'DELETE FROM public.students WHERE user_id = auth.uid()'),
  ('autonomo', 'edita o próprio plano', 'UPDATE public.training_plans SET payload = ''{"a":1}'''),
  ('autonomo', 'apaga o próprio plano', 'DELETE FROM public.training_plans'),
  ('autonomo', 'cria plano', 'INSERT INTO public.training_plans (student_id, plan_type, payload) SELECT id, ''5km'', ''{}'' FROM public.students WHERE user_id = auth.uid()'),
  ('so_assessoria', 'edita o próprio plano', 'UPDATE public.training_plans SET payload = ''{"a":1}'''),
  ('novo', 'cria o próprio cadastro', 'INSERT INTO public.students (full_name, user_id) VALUES (''x'', auth.uid())'),
  ('coach', 'edita aluno sem login', 'UPDATE public.students SET full_name = ''y'' WHERE full_name = ''Sem login'''),
  ('coach', 'cadastra aluno', format('INSERT INTO public.students (full_name, coach_id, company_id) VALUES (''z'', auth.uid(), %L)', pg_temp.id('emp_a'))),
  ('coach', 'apaga aluno', 'DELETE FROM public.students WHERE full_name = ''Sem login''')) t(w, n, q);
SELECT pg_temp.ok(pg_temp.try('dono_a', 'SELECT count(id) FROM public.students') = '3', 'dono vê o roster da assessoria');
SELECT pg_temp.ok(true, 'FIM');
