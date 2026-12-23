-- Continua a transação dos testes da Garmin: usa pg_temp.ok, run_as, w() e as
-- assessorias de garmin_coach_sending.sql. Termina em ROLLBACK.
INSERT INTO w (name) VALUES ('ficha'), ('ficha_sem_email'), ('ficha_treinador'), ('aluno'), ('outro');
INSERT INTO public.students (id, full_name, email, coach_id, company_id) VALUES
  (pg_temp.w('ficha'), 'Aluna Convidada', ' Aluna-Convite@Example.test ', pg_temp.w('treinador'), pg_temp.w('emp')),
  (pg_temp.w('ficha_sem_email'), 'Sem Email', NULL, pg_temp.w('treinador'), pg_temp.w('emp')),
  (pg_temp.w('ficha_treinador'), 'Email Trocado', (SELECT email FROM auth.users WHERE id = pg_temp.w('dono')), pg_temp.w('treinador'), pg_temp.w('emp'));
CREATE FUNCTION pg_temp.invite(_student text, _hash text) RETURNS text LANGUAGE sql AS $$
  SELECT public.create_student_invite(pg_temp.w(_student), repeat(_hash, 64), pg_temp.w('treinador')) $$;
CREATE FUNCTION pg_temp.accept(_hash text, _user text) RETURNS text LANGUAGE sql AS $$
  SELECT public.accept_student_invite(repeat(_hash, 64), pg_temp.w(_user)) $$;

SELECT pg_temp.ok(pg_temp.invite('ficha_sem_email', 'a') = 'no_email', 'convite: ficha sem e-mail é recusada');
SELECT pg_temp.ok(pg_temp.invite('ficha_treinador', 'a') = 'staff_account', 'convite: e-mail de treinador é recusado');
SELECT pg_temp.ok(pg_temp.invite('ficha', 'a') = 'ok' AND pg_temp.invite('ficha', 'b') = 'ok', 'convite: gera e gera de novo');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.get_student_invite(repeat('a', 64))), 'convite: link novo cancela o anterior');
SELECT pg_temp.ok((SELECT email = 'aluna-convite@example.test' FROM public.get_student_invite(repeat('b', 64))), 'convite: link válido mostra o e-mail da ficha');

INSERT INTO auth.users (id, email, email_confirmed_at, raw_user_meta_data) VALUES
  (pg_temp.w('outro'), 'outra-pessoa@example.test', now(), '{"signup_type":"runner"}'),
  (pg_temp.w('aluno'), 'aluna-convite@example.test', NULL, '{"signup_type":"runner","full_name":"Aluna"}');
SELECT pg_temp.ok(pg_temp.accept('b', 'outro') = 'other_email', 'convite: conta de outro e-mail não assume a ficha');
SELECT pg_temp.ok(pg_temp.accept('b', 'aluno') = 'other_email', 'convite: e-mail não confirmado não assume a ficha');
UPDATE auth.users SET email_confirmed_at = now() WHERE id = pg_temp.w('aluno');
UPDATE public.student_invites SET expires_at = now() - interval '1 second' WHERE student_id = pg_temp.w('ficha');
SELECT pg_temp.ok(pg_temp.accept('b', 'aluno') = 'invalid', 'convite: vencido não vale');
UPDATE public.student_invites SET expires_at = now() + interval '1 day' WHERE student_id = pg_temp.w('ficha');
SELECT pg_temp.ok(pg_temp.accept('b', 'aluno') = 'ok', 'convite: aluno assume a própria ficha');
SELECT pg_temp.ok((SELECT s.user_id = pg_temp.w('aluno') AND s.coach_id = pg_temp.w('treinador') AND p.runner_onboarding_completed
  FROM public.students s JOIN public.profiles p ON p.id = s.user_id WHERE s.id = pg_temp.w('ficha')), 'convite: mantém o treinador e dispensa o questionário');
SELECT pg_temp.ok(pg_temp.accept('b', 'aluno') = 'invalid' AND pg_temp.invite('ficha', 'c') = 'has_login', 'convite: uso único');
INSERT INTO public.students (id, full_name, email, coach_id) VALUES (gen_random_uuid(), 'Repetida', 'aluna-convite@example.test', pg_temp.w('treinador'));
SELECT pg_temp.ok((SELECT public.create_student_invite(id, repeat('d', 64), pg_temp.w('treinador')) = 'has_own_record' FROM public.students WHERE full_name = 'Repetida' AND coach_id = pg_temp.w('treinador')), 'convite: e-mail que já tem ficha com acesso é recusado');

SELECT pg_temp.ok(pg_temp.run_as(r, pg_temp.w('aluno'), q) = 'erro:42501', 'convite: ' || r || ' não acessa direto: ' || left(q, 40))
FROM unnest(ARRAY['anon', 'authenticated']) r,
     unnest(ARRAY['SELECT count(*) FROM public.student_invites', 'SELECT public.accept_student_invite(''x'', NULL)', 'SELECT count(*) FROM public.garmin_recent_runs(NULL, current_date)', 'SELECT count(*) FROM public.get_student_invite(''x'')']) q;
SELECT pg_temp.ok(pg_temp.run_as('service_role', NULL, 'SELECT count(*) FROM public.get_student_invite(''x'')') = '0', 'convite: o backend consulta');

-- Corridas no painel do treinador
INSERT INTO public.garmin_connections (user_id, garmin_user_id, access_token_enc, refresh_token_enc)
VALUES (pg_temp.w('aluno'), 'garmin-convite', 'v1.aa.bb', 'v1.cc.dd');
INSERT INTO public.garmin_consents (user_id, purpose, document_version) VALUES (pg_temp.w('aluno'), 'activities', 'teste');
SELECT public.garmin_save_activity(pg_temp.w('aluno'), 'r1', 'RUNNING', now(), current_date, 1800, 5000, 150::smallint, false);
CREATE FUNCTION pg_temp.board(_name text) RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM public.garmin_recent_runs(pg_temp.w(_name), current_date - 14) WHERE athlete_id = pg_temp.w('aluno') $$;
SELECT pg_temp.ok(pg_temp.board('dono') = 0, 'painel: sem autorização do aluno não aparece');
INSERT INTO public.garmin_company_authorizations (user_id, company_id, purpose) VALUES (pg_temp.w('aluno'), pg_temp.w('emp'), 'data');
SELECT pg_temp.ok(pg_temp.board('dono') = 1 AND pg_temp.board('treinador') = 1, 'painel: dono e treinador veem');
SELECT pg_temp.ok(pg_temp.board('colega') = 0 AND pg_temp.board('dono_b') = 0 AND pg_temp.board('aluno') = 0, 'painel: colega sem vínculo, outra assessoria e o aluno não veem');
SELECT pg_temp.ok(true, 'FIM');
