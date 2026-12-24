-- Continua a transação de garmin_activities.sql (pessoas e pg_temp.*), com um atleta próprio.
INSERT INTO w (name) VALUES ('detalhista');
INSERT INTO auth.users (id, email, raw_user_meta_data)
VALUES (pg_temp.w('detalhista'), 'detalhe-' || pg_temp.w('detalhista') || '@example.test', '{"signup_type":"runner"}');
INSERT INTO public.students (full_name, user_id, coach_id, company_id)
VALUES ('Detalhista', pg_temp.w('detalhista'), pg_temp.w('treinador'), pg_temp.w('emp'));
CREATE FUNCTION pg_temp.det() RETURNS boolean LANGUAGE sql AS $$
  SELECT public.garmin_save_run_details(pg_temp.w('detalhista'), '2026-12-20T10:00Z', '{"step":5}') $$;
CREATE FUNCTION pg_temp.ext() RETURNS boolean LANGUAGE sql AS $$
  SELECT public.garmin_save_run_extras(pg_temp.w('detalhista'), 'r', '{"maxHeartRate":180,"calories":300,"device":"x","avgCadence":null}') $$;
CREATE FUNCTION pg_temp.coach_det() RETURNS boolean LANGUAGE sql AS $$
  SELECT public.garmin_user_can_view(pg_temp.w('dono'), pg_temp.w('detalhista'), 'activity_details') $$;
CREATE FUNCTION pg_temp.retire(_p text) RETURNS void LANGUAGE sql AS $$
  UPDATE public.garmin_consents SET revoked_at = GREATEST(now(), granted_at)
   WHERE user_id = pg_temp.w('detalhista') AND purpose = _p AND revoked_at IS NULL $$;

INSERT INTO public.garmin_consents (user_id, purpose, document_version) VALUES (pg_temp.w('detalhista'), 'activities', 't');
SELECT public.garmin_save_activity(pg_temp.w('detalhista'), 'r', 'RUNNING', '2026-12-20T10:00Z', '2026-12-20', 1800, 5000, 150::smallint, false);
SELECT pg_temp.ok(NOT pg_temp.det() AND NOT pg_temp.ext() AND (SELECT max_heart_rate IS NULL FROM public.garmin_activities WHERE user_id = pg_temp.w('detalhista')), 'detalhes: autorizar corridas não libera detalhes');
INSERT INTO public.garmin_consents (user_id, purpose, document_version) VALUES (pg_temp.w('detalhista'), 'activity_details', 't');
SELECT pg_temp.ok(pg_temp.det() AND pg_temp.det() AND pg_temp.ext(), 'detalhes: com aceite grava');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM public.garmin_run_details WHERE user_id = pg_temp.w('detalhista')) AND (SELECT max_heart_rate = 180 AND avg_cadence IS NULL FROM public.garmin_activities WHERE user_id = pg_temp.w('detalhista')), 'detalhes: repetir atualiza, não duplica');
INSERT INTO public.garmin_company_authorizations (user_id, company_id, purpose) VALUES (pg_temp.w('detalhista'), pg_temp.w('emp'), 'details');
SELECT pg_temp.ok(NOT pg_temp.coach_det(), 'detalhes: assessoria sem permissão das corridas não vê');
INSERT INTO public.garmin_company_authorizations (user_id, company_id, purpose) VALUES (pg_temp.w('detalhista'), pg_temp.w('emp'), 'data');
SELECT pg_temp.ok(pg_temp.coach_det() AND NOT public.garmin_user_can_view(pg_temp.w('dono_b'), pg_temp.w('detalhista'), 'activity_details'), 'detalhes: só a assessoria autorizada vê');
INSERT INTO public.garmin_connections (user_id, garmin_user_id, status, access_token_enc, refresh_token_enc, permissions, connected_at)
VALUES (pg_temp.w('detalhista'), 'g-detalhista', 'connected', 'v1.a.b', 'v1.a.b', '{ACTIVITY_EXPORT}', now());
CREATE FUNCTION pg_temp.seen_device() RETURNS text LANGUAGE sql AS $$
  SELECT COALESCE(max(device_name), 'nenhum') || ':' || count(*) FROM public.garmin_recent_runs(pg_temp.w('dono'), '2026-12-01') WHERE athlete_id = pg_temp.w('detalhista') $$;
SELECT pg_temp.ok(pg_temp.seen_device() = 'x:1', 'crédito: com a permissão dos detalhes a lista traz o relógio');
UPDATE public.garmin_company_authorizations SET revoked_at = GREATEST(now(), granted_at) WHERE user_id = pg_temp.w('detalhista') AND purpose = 'details';
SELECT pg_temp.ok(pg_temp.seen_device() = 'nenhum:1', 'crédito: sem a permissão a corrida aparece sem o modelo');
INSERT INTO public.garmin_company_authorizations (user_id, company_id, purpose) VALUES (pg_temp.w('detalhista'), pg_temp.w('emp'), 'details');
SELECT pg_temp.ok(pg_temp.run_as(r, pg_temp.w('detalhista'), 'SELECT count(*) FROM public.garmin_run_details') = 'erro:42501', 'detalhes: ' || r || ' não lê a tabela direto')
FROM unnest(ARRAY['anon', 'authenticated']) r;
SELECT pg_temp.ok(pg_temp.run_as('service_role', NULL, format('SELECT public.garmin_save_run_details(%L, now(), ''{}'')', pg_temp.w('detalhista'))) IN ('true', 't'), 'detalhes: o backend consegue gravar');
SELECT pg_temp.retire('activity_details');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.garmin_run_details WHERE user_id = pg_temp.w('detalhista')) AND (SELECT max_heart_rate IS NULL AND calories IS NULL AND distance_meters = 5000 FROM public.garmin_activities WHERE user_id = pg_temp.w('detalhista')), 'detalhes: retirar apaga os detalhes e mantém a corrida');
INSERT INTO public.garmin_consents (user_id, purpose, document_version) VALUES (pg_temp.w('detalhista'), 'activity_details', 't');
SELECT pg_temp.ok(pg_temp.det() AND NOT pg_temp.coach_det(), 'detalhes: aceitar de novo não devolve o acesso da assessoria');
SELECT pg_temp.retire('activities');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.garmin_consents WHERE user_id = pg_temp.w('detalhista') AND revoked_at IS NULL) AND NOT EXISTS (SELECT 1 FROM public.garmin_run_details WHERE user_id = pg_temp.w('detalhista')) AND NOT pg_temp.det(), 'detalhes: retirar as corridas retira tudo');
INSERT INTO public.garmin_consents (user_id, purpose, document_version) VALUES (pg_temp.w('detalhista'), 'activities', 't'), (pg_temp.w('detalhista'), 'activity_details', 't');
SELECT pg_temp.det();
UPDATE public.garmin_consents SET revoked_at = GREATEST(now(), granted_at) WHERE user_id = pg_temp.w('detalhista') AND revoked_at IS NULL;
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.garmin_run_details WHERE user_id = pg_temp.w('detalhista')), 'detalhes: retirar tudo de uma vez (desconectar) apaga');
SELECT pg_temp.ok(true, 'FIM');
