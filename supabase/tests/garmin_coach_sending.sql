-- Continua a transação de garmin_phase1.sql e garmin_lifecycle.sql: usa pg_temp.ok,
-- fails e run_as, com pessoas próprias. Termina em ROLLBACK.
CREATE TEMP TABLE w (name text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid());
INSERT INTO w (name) VALUES ('atleta'), ('dono'), ('treinador'), ('gestor'), ('colega'), ('dono_b'),
  ('admin'), ('emp'), ('emp_b');
CREATE FUNCTION pg_temp.w(_name text) RETURNS uuid LANGUAGE sql STABLE AS
  $$ SELECT id FROM w WHERE name = _name $$;
CREATE FUNCTION pg_temp.sends(_name text) RETURNS boolean LANGUAGE sql AS
  $$ SELECT public.garmin_user_can_send(pg_temp.w(_name), pg_temp.w('atleta')) $$;

INSERT INTO auth.users (id, email, raw_user_meta_data)
SELECT id, 'envio-' || name || '-' || id || '@example.test', '{"signup_type":"runner"}'::jsonb
FROM w WHERE name NOT LIKE 'emp%';
INSERT INTO public.companies (id, name, status, plan, billing_cycle, expires_at)
SELECT pg_temp.w(n), 'Envio ' || n, c.status, c.plan, c.billing_cycle, now() + interval '30 days'
FROM unnest(ARRAY['emp', 'emp_b']) n,
     (SELECT status, plan, billing_cycle FROM public.companies WHERE id = pg_temp.id('emp_b')) c;
INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.w('admin'), 'admin') ON CONFLICT DO NOTHING;
INSERT INTO public.company_members (company_id, user_id, role, can_manage_training) VALUES
  (pg_temp.w('emp'), pg_temp.w('dono'), 'owner', true),
  (pg_temp.w('emp'), pg_temp.w('treinador'), 'coach', false),
  (pg_temp.w('emp'), pg_temp.w('gestor'), 'coach', true),
  (pg_temp.w('emp'), pg_temp.w('colega'), 'coach', false),
  (pg_temp.w('emp_b'), pg_temp.w('dono_b'), 'owner', true);
INSERT INTO public.students (full_name, user_id, coach_id, company_id)
VALUES ('Atleta envio', pg_temp.w('atleta'), pg_temp.w('treinador'), pg_temp.w('emp'));

SELECT pg_temp.ok(pg_temp.sends('atleta'), 'envio: o próprio atleta pode');
SELECT pg_temp.ok(NOT pg_temp.sends('dono') AND NOT pg_temp.sends('treinador'), 'envio: sem autorização a assessoria não pode');
INSERT INTO public.garmin_consents (user_id, purpose, document_version)
VALUES (pg_temp.w('atleta'), 'activities', 'teste'), (pg_temp.w('atleta'), 'workouts', 'teste');
INSERT INTO public.garmin_company_authorizations (user_id, company_id) VALUES (pg_temp.w('atleta'), pg_temp.w('emp'));
SELECT pg_temp.ok(NOT pg_temp.sends('dono'), 'envio: autorizar ver dados não autoriza enviar');
UPDATE public.garmin_company_authorizations SET revoked_at = now() WHERE user_id = pg_temp.w('atleta');
INSERT INTO public.garmin_company_authorizations (user_id, company_id, purpose)
VALUES (pg_temp.w('atleta'), pg_temp.w('emp'), 'workouts');
SELECT pg_temp.ok(pg_temp.sends('dono') AND pg_temp.sends('treinador') AND pg_temp.sends('gestor'), 'envio: dono, treinador vinculado e gestor podem');
SELECT pg_temp.ok(NOT pg_temp.sends('colega'), 'envio: colega sem vínculo não pode');
SELECT pg_temp.ok(NOT pg_temp.sends('dono_b') AND NOT pg_temp.sends('admin'), 'envio: outra assessoria e admin global não podem');
SELECT pg_temp.ok(NOT public.garmin_user_can_view(pg_temp.w('dono'), pg_temp.w('atleta'), 'activities'), 'envio: autorizar enviar não mostra atividades');
SELECT pg_temp.ok(NOT public.garmin_user_can_send(NULL, pg_temp.w('atleta')), 'envio: remetente nulo não pode');
UPDATE public.companies SET expires_at = now() - interval '1 day' WHERE id = pg_temp.w('emp');
SELECT pg_temp.ok(NOT pg_temp.sends('dono') AND pg_temp.sends('atleta'), 'envio: assessoria vencida não pode, atleta pode');
UPDATE public.companies SET expires_at = now() + interval '30 days' WHERE id = pg_temp.w('emp');

CREATE FUNCTION pg_temp.claim(_hash text, _force boolean DEFAULT false) RETURNS text LANGUAGE sql AS $$
  SELECT claimed || ':' || current_status || ':' || COALESCE(previous_workout_id::text, '-')
  FROM public.garmin_claim_send(pg_temp.w('atleta'), '2030-01-01', '10km:T1', _hash, pg_temp.w('dono'), _force) $$;
CREATE FUNCTION pg_temp.mark(_status text, _id bigint DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  UPDATE public.garmin_workout_sends SET status = _status, garmin_workout_id = COALESCE(_id, garmin_workout_id)
  WHERE user_id = pg_temp.w('atleta') $$;
SELECT pg_temp.ok(pg_temp.claim('a') = 'true:sending:-', 'reserva: primeiro envio');
SELECT pg_temp.ok(pg_temp.claim('a') = 'false:sending:-' AND pg_temp.claim('a', true) = 'false:sending:-', 'reserva: envio em andamento não duplica');
SELECT pg_temp.mark('sent', 77);
SELECT pg_temp.ok(pg_temp.claim('a') = 'false:sent:77', 'reserva: igual já enviado não repete');
SELECT pg_temp.ok(pg_temp.claim('b') = 'true:sending:77', 'reserva: conteúdo novo substitui o antigo');
SELECT pg_temp.mark('unconfirmed');
SELECT pg_temp.ok(pg_temp.claim('b') = 'false:unconfirmed:77', 'reserva: incerto não repete sozinho');
SELECT pg_temp.ok(pg_temp.claim('b', true) = 'true:sending:77', 'reserva: incerto repete a pedido');
SELECT pg_temp.mark('failed');
SELECT pg_temp.ok(pg_temp.claim('b') = 'true:sending:77', 'reserva: recusado pode repetir');

SELECT pg_temp.ok(pg_temp.run_as(r, pg_temp.w('atleta'), 'SELECT count(*) FROM public.garmin_workout_sends') = 'erro:42501', 'envio: ' || r || ' não lê o registro')
FROM unnest(ARRAY['anon', 'authenticated']) r;
SELECT pg_temp.ok(pg_temp.run_as('authenticated', pg_temp.w('dono'), format('SELECT public.garmin_user_can_send(%L, %L)', pg_temp.w('dono'), pg_temp.w('atleta'))) = 'erro:42501', 'envio: usuário não chama a regra direto');
SELECT pg_temp.ok(pg_temp.run_as('service_role', NULL, format('SELECT claimed FROM public.garmin_claim_send(%L, ''2030-01-02'', ''k'', ''h'', %L, false)', pg_temp.w('atleta'), pg_temp.w('dono'))) IN ('true', 't'), 'envio: o backend consegue reservar');

INSERT INTO public.garmin_connections (user_id, garmin_user_id, access_token_enc, refresh_token_enc)
VALUES (pg_temp.w('atleta'), 'garmin-envio', 'v1.aa.bb', 'v1.cc.dd');
SELECT public.garmin_finish_disconnect(pg_temp.w('atleta'), 'athlete', NULL);
SELECT pg_temp.ok(NOT pg_temp.sends('dono'), 'desconectar retira a autorização de envio');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.garmin_workout_sends WHERE user_id = pg_temp.w('atleta')), 'desconectar apaga o registro de envios');
SELECT pg_temp.ok(true, 'FIM');
