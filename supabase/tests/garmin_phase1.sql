-- Executado por scripts/verify-garmin-phase1.mjs dentro de uma transação que
-- SEMPRE termina em ROLLBACK. Todos os dados são fictícios.
CREATE FUNCTION pg_temp.ok(_pass boolean, _name text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN RAISE NOTICE '% %', CASE WHEN _pass IS TRUE THEN 'PASS' ELSE 'FAIL' END, _name; END $$;

-- Executa SQL e confere que falha com o SQLSTATE esperado.
CREATE FUNCTION pg_temp.fails(_sql text, _state text, _name text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE _got text := 'nenhum erro';
BEGIN
  BEGIN EXECUTE _sql; EXCEPTION WHEN OTHERS THEN _got := SQLSTATE; END;
  PERFORM pg_temp.ok(_got = _state, _name || ' [' || _got || ']');
END $$;

-- Executa SQL como um papel do Supabase; devolve o texto ou "erro:<SQLSTATE>".
CREATE FUNCTION pg_temp.run_as(_role text, _uid uuid, _sql text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE _out text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _uid, 'role', _role)::text, true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(_uid::text, ''), true);
  BEGIN
    EXECUTE format('SET LOCAL ROLE %I', _role);
    EXECUTE _sql INTO _out;
  EXCEPTION WHEN OTHERS THEN _out := 'erro:' || SQLSTATE;
  END;
  RESET ROLE;
  RETURN _out;
END $$;

CREATE TEMP TABLE u (name text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid());
INSERT INTO u (name) VALUES ('atleta'), ('atleta2'), ('dono_a'), ('treinador_a'), ('colega_a'),
  ('gestor_a'), ('dono_b'), ('admin'), ('emp_a'), ('emp_b');
CREATE FUNCTION pg_temp.id(_name text) RETURNS uuid LANGUAGE sql STABLE AS
  $$ SELECT id FROM u WHERE name = _name $$;
CREATE FUNCTION pg_temp.sees(_viewer text, _purpose text DEFAULT 'activities') RETURNS boolean LANGUAGE sql AS
  $$ SELECT public.garmin_user_can_view(pg_temp.id(_viewer), pg_temp.id('atleta'), _purpose) $$;

INSERT INTO auth.users (id, email, raw_user_meta_data)
  SELECT id, name || '-garmin@example.test', '{"created_by_admin": true}' FROM u WHERE name NOT LIKE 'emp%';
SELECT set_config('app.company_validity_write_authorized', 'true', true),
       set_config('app.company_plan_write_authorized', 'true', true);
INSERT INTO public.companies (id, name, status, plan, billing_cycle, expires_at)
  SELECT id, name, 'active', (enum_range(NULL::public.company_plan))[1],
         (enum_range(NULL::public.company_billing_cycle))[1], now() + interval '30 days'
  FROM u WHERE name LIKE 'emp%';
INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('admin'), 'admin') ON CONFLICT DO NOTHING;
DELETE FROM public.company_members WHERE user_id IN (SELECT id FROM u);
INSERT INTO public.company_members (company_id, user_id, role, can_manage_training) VALUES
  (pg_temp.id('emp_a'), pg_temp.id('dono_a'), 'owner', true),
  (pg_temp.id('emp_a'), pg_temp.id('treinador_a'), 'coach', false),
  (pg_temp.id('emp_a'), pg_temp.id('colega_a'), 'coach', false),
  (pg_temp.id('emp_a'), pg_temp.id('gestor_a'), 'coach', true),
  (pg_temp.id('emp_b'), pg_temp.id('dono_b'), 'owner', true);
INSERT INTO public.students (full_name, user_id, coach_id, company_id)
  VALUES ('Atleta Fictício', pg_temp.id('atleta'), pg_temp.id('treinador_a'), pg_temp.id('emp_a'));

-- ── Acesso ──────────────────────────────────────────────────────────────────
SELECT pg_temp.ok(pg_temp.sees('atleta'), 'atleta vê os próprios dados');
SELECT pg_temp.ok(NOT pg_temp.sees('dono_a'), 'sem autorização nem consentimento, assessoria não vê');
INSERT INTO public.garmin_consents (user_id, purpose, document_version)
  VALUES (pg_temp.id('atleta'), 'activities', 'teste');
SELECT pg_temp.ok(NOT pg_temp.sees('dono_a'), 'só consentimento, sem autorizar a assessoria: não vê');
INSERT INTO public.garmin_company_authorizations (user_id, company_id)
  VALUES (pg_temp.id('atleta'), pg_temp.id('emp_a'));
SELECT pg_temp.ok(pg_temp.sees('dono_a'), 'dono da assessoria autorizada vê atividades');
SELECT pg_temp.ok(pg_temp.sees('gestor_a'), 'membro com permissão de treino vê');
SELECT pg_temp.ok(pg_temp.sees('treinador_a'), 'treinador vinculado vê');
SELECT pg_temp.ok(NOT pg_temp.sees('colega_a'), 'colega sem permissão nem vínculo não vê');
SELECT pg_temp.ok(NOT pg_temp.sees('dono_b'), 'outra assessoria não vê');
SELECT pg_temp.ok(NOT pg_temp.sees('admin'), 'admin global não vê');
SELECT pg_temp.ok(NOT pg_temp.sees('atleta2'), 'outro atleta não vê');
SELECT pg_temp.ok(NOT pg_temp.sees('dono_a', 'health'), 'consentir atividades não libera saúde');
SELECT pg_temp.ok(NOT pg_temp.sees('dono_a', 'workouts') AND NOT pg_temp.sees('atleta', 'qualquer'),
  'finalidade que não é de leitura é negada');
SELECT pg_temp.ok(NOT public.garmin_user_can_view(NULL, pg_temp.id('atleta'), 'activities')
  AND NOT public.garmin_user_can_view(NULL, NULL, 'activities')
  AND NOT public.garmin_user_can_view(pg_temp.id('atleta'), pg_temp.id('atleta'), NULL), 'valores nulos negam');

SELECT set_config('app.company_validity_write_authorized', 'true', true);
UPDATE public.companies SET expires_at = now() - interval '1 day' WHERE id = pg_temp.id('emp_a');
SELECT pg_temp.ok(NOT pg_temp.sees('dono_a') AND NOT pg_temp.sees('treinador_a'), 'assessoria vencida perde acesso');
SELECT pg_temp.ok(pg_temp.sees('atleta'), 'atleta continua vendo com assessoria vencida');
UPDATE public.companies SET expires_at = now() + interval '30 days' WHERE id = pg_temp.id('emp_a');

UPDATE public.students SET company_id = pg_temp.id('emp_b') WHERE user_id = pg_temp.id('atleta');
SELECT pg_temp.ok(NOT pg_temp.sees('treinador_a'), 'após transferência, treinador original não vê');
SELECT pg_temp.ok(NOT pg_temp.sees('dono_b'), 'nova assessoria só vê após nova autorização');
UPDATE public.students SET company_id = pg_temp.id('emp_a') WHERE user_id = pg_temp.id('atleta');
UPDATE public.garmin_consents SET revoked_at = now() WHERE user_id = pg_temp.id('atleta');
SELECT pg_temp.ok(NOT pg_temp.sees('dono_a'), 'consentimento revogado corta o acesso');

-- ── Papéis do banco ─────────────────────────────────────────────────────────
INSERT INTO public.garmin_consents (user_id, purpose, document_version) VALUES
  (pg_temp.id('atleta'), 'activities', 'teste'), (pg_temp.id('atleta2'), 'activities', 'teste');
INSERT INTO public.garmin_connections (user_id, garmin_user_id, access_token_enc, refresh_token_enc)
  VALUES (pg_temp.id('atleta'), 'garmin-ficticio', 'v1.aa.bb', 'v1.cc.dd');

SELECT pg_temp.ok(pg_temp.run_as(r, pg_temp.id('atleta'), format(q, t)) = 'erro:42501', format('%s: %s em %s negado', r, op, t))
FROM unnest(ARRAY['anon', 'authenticated']) r,
     unnest(ARRAY['garmin_connections', 'garmin_oauth_states']) t,
     (VALUES ('SELECT', 'SELECT count(*) FROM public.%I'), ('DELETE', 'WITH d AS (DELETE FROM public.%I RETURNING 1) SELECT count(*) FROM d')) o(op, q);
SELECT pg_temp.ok(pg_temp.run_as('authenticated', pg_temp.id('atleta'), format(q, t)) = 'erro:42501', format('atleta não grava direto em %s: %s', t, op))
FROM unnest(ARRAY['garmin_consents', 'garmin_company_authorizations']) t,
     (VALUES ('UPDATE', 'WITH d AS (UPDATE public.%I SET revoked_at = NULL RETURNING 1) SELECT count(*) FROM d'),
             ('DELETE', 'WITH d AS (DELETE FROM public.%I RETURNING 1) SELECT count(*) FROM d')) o(op, q);
SELECT pg_temp.ok(pg_temp.run_as('anon', NULL, 'SELECT count(*) FROM public.garmin_consents') = 'erro:42501', 'anônimo não lê consentimentos');
SELECT pg_temp.ok(pg_temp.run_as('authenticated', pg_temp.id('atleta'), 'SELECT count(*) FROM public.garmin_consents') = '2', 'atleta lê só os próprios consentimentos');
SELECT pg_temp.ok(pg_temp.run_as('authenticated', pg_temp.id('dono_a'), 'SELECT count(*) FROM public.garmin_consents') = '0', 'assessoria não lê consentimentos');
SELECT pg_temp.ok(pg_temp.run_as('service_role', NULL, 'SELECT count(*) FROM public.garmin_connections WHERE garmin_user_id = ''garmin-ficticio''') = '1', 'backend acessa as conexões');
SELECT pg_temp.ok(pg_temp.run_as('authenticated', pg_temp.id('dono_a'),
  format('SELECT public.garmin_can_view(%L, ''activities'')', pg_temp.id('atleta'))) = 'true', 'garmin_can_view usa o usuário da sessão');
SELECT pg_temp.ok(pg_temp.run_as('authenticated', pg_temp.id('dono_b'),
  format('SELECT public.garmin_can_view(%L, ''activities'')', pg_temp.id('atleta'))) = 'false', 'garmin_can_view nega outra assessoria');
SELECT pg_temp.ok(pg_temp.run_as('authenticated', pg_temp.id('dono_b'),
  format('SELECT public.garmin_user_can_view(%L, %L, ''activities'')', pg_temp.id('dono_a'), pg_temp.id('atleta'))) = 'erro:42501',
  'usuário não pode se passar por outro visualizador');

-- ── Restrições ──────────────────────────────────────────────────────────────
SELECT pg_temp.fails(format('INSERT INTO public.garmin_connections (user_id, garmin_user_id, access_token_enc, refresh_token_enc) VALUES (%L, ''garmin-ficticio'', ''v1.aa.bb'', ''v1.cc.dd'')', pg_temp.id('atleta2')),
  '23505', 'mesma conta Garmin em dois atletas é recusada');
SELECT pg_temp.fails(format('INSERT INTO public.garmin_connections (user_id, garmin_user_id, access_token_enc, refresh_token_enc) VALUES (%L, ''outro'', ''token-em-texto-puro'', ''v1.cc.dd'')', pg_temp.id('atleta2')),
  '23514', 'token em texto puro é recusado');
SELECT pg_temp.fails('UPDATE public.garmin_connections SET status = ''disconnected'', disconnected_at = now()',
  '23514', 'desconectar sem apagar tokens é recusado');
UPDATE public.garmin_connections SET status = 'disconnected', disconnected_at = now(), access_token_enc = NULL, refresh_token_enc = NULL;
INSERT INTO public.garmin_connections (user_id, garmin_user_id, access_token_enc, refresh_token_enc)
  VALUES (pg_temp.id('atleta2'), 'garmin-ficticio', 'v1.aa.bb', 'v1.cc.dd');
SELECT pg_temp.ok(true, 'após desconectar, a conta Garmin pode ser usada por outro atleta');
SELECT pg_temp.fails(format('INSERT INTO public.garmin_consents (user_id, purpose, document_version) VALUES (%L, ''activities'', ''teste'')', pg_temp.id('atleta')),
  '23505', 'dois consentimentos ativos para a mesma finalidade são recusados');
SELECT pg_temp.fails(format('INSERT INTO public.garmin_consents (user_id, purpose, document_version, granted_by) VALUES (%L, ''health'', ''teste'', ''guardian'')', pg_temp.id('atleta')),
  '23514', 'consentimento de responsável exige nome');
SELECT pg_temp.fails(format('INSERT INTO public.garmin_company_authorizations (user_id, company_id) VALUES (%L, %L)', pg_temp.id('atleta'), pg_temp.id('emp_b')),
  '23505', 'só uma assessoria autorizada por vez');
SELECT pg_temp.fails(format('INSERT INTO public.garmin_oauth_states (state_hash, browser_hash, user_id, code_verifier_enc) VALUES (''state-puro'', repeat(''a'', 64), %L, ''v1.aa.bb'')', pg_temp.id('atleta')),
  '23514', 'state sem hash é recusado');
INSERT INTO public.garmin_oauth_states (state_hash, browser_hash, user_id, code_verifier_enc)
  VALUES (repeat('a', 64), repeat('b', 64), pg_temp.id('atleta'), 'v1.aa.bb');
SELECT pg_temp.ok((SELECT expires_at - created_at = interval '10 minutes' FROM public.garmin_oauth_states WHERE state_hash = repeat('a', 64)), 'state expira em 10 minutos');

DELETE FROM auth.users WHERE id = pg_temp.id('atleta');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.garmin_connections WHERE user_id = pg_temp.id('atleta'))
  AND NOT EXISTS (SELECT 1 FROM public.garmin_consents WHERE user_id = pg_temp.id('atleta'))
  AND NOT EXISTS (SELECT 1 FROM public.garmin_oauth_states WHERE user_id = pg_temp.id('atleta'))
  AND NOT EXISTS (SELECT 1 FROM public.garmin_company_authorizations WHERE user_id = pg_temp.id('atleta')),
  'excluir o usuário apaga conexão, consentimentos, states e autorizações');
SELECT pg_temp.ok(true, 'FIM');
