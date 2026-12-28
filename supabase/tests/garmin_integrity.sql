-- Continua a transação de garmin_run_links.sql (pessoas e pg_temp.*), com atletas próprios.
INSERT INTO w (name) VALUES ('integra'), ('vizinha');
INSERT INTO auth.users (id, email, raw_user_meta_data)
SELECT id, 'integridade-' || name || '-' || id || '@example.test', '{"signup_type":"runner"}'::jsonb
FROM w WHERE name IN ('integra', 'vizinha');
INSERT INTO public.students (full_name, user_id, coach_id, company_id)
VALUES ('Integra', pg_temp.w('integra'), pg_temp.w('treinador'), pg_temp.w('emp'));
INSERT INTO public.garmin_connections (user_id, garmin_user_id, status, access_token_enc, refresh_token_enc)
VALUES (pg_temp.w('integra'), 'g-' || pg_temp.w('integra'), 'connected', 'v1.a.b', 'v1.a.b');
INSERT INTO public.garmin_company_authorizations (user_id, company_id, purpose)
VALUES (pg_temp.w('integra'), pg_temp.w('emp'), 'data');
CREATE FUNCTION pg_temp.rc(_id text, _patch jsonb DEFAULT '{}', _who text DEFAULT 'integra') RETURNS text LANGUAGE sql AS $$
  SELECT public.garmin_receive_activity(pg_temp.w(_who), jsonb_build_object('summary_id', _id,
    'activity_type', 'RUNNING', 'started_at', '2027-02-01T10:00Z', 'local_date', '2027-02-01',
    'duration_seconds', 1800, 'distance_meters', 5000, 'avg_heart_rate', 150, 'is_manual', false) || _patch) $$;
CREATE FUNCTION pg_temp.act(_id text) RETURNS public.garmin_activities LANGUAGE sql AS $$
  SELECT a FROM public.garmin_activities a WHERE user_id = pg_temp.w('integra') AND summary_id = _id $$;
CREATE FUNCTION pg_temp.issues(_kind text) RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM public.garmin_activity_issues WHERE user_id = pg_temp.w('integra') AND kind = _kind $$;

SELECT pg_temp.ok(pg_temp.rc('a') = 'not_allowed' AND pg_temp.act('a') IS NULL, 'integridade: sem consentimento não grava');
INSERT INTO public.garmin_consents (user_id, purpose, document_version)
VALUES (pg_temp.w('integra'), 'activities', 't'), (pg_temp.w('vizinha'), 'activities', 't');

-- Repetição e versões
SELECT pg_temp.ok(pg_temp.rc('a', '{"calories": 300, "device_name": "Relógio"}') = 'saved' AND (pg_temp.act('a')).calories IS NULL AND (pg_temp.act('a')).device_name IS NULL, 'integridade: sem o aceite dos detalhes, os extras não são gravados');
SELECT pg_temp.ok(pg_temp.rc('a') = 'duplicate' AND pg_temp.rc('a') = 'duplicate' AND pg_temp.issues('conflict') = 0, 'integridade: repetir não muda nada');
SELECT pg_temp.ok(pg_temp.rc('a', '{"distance_meters": 6000}') = 'conflict' AND (pg_temp.act('a')).distance_meters = 5000, 'integridade: sem saber qual é a mais nova, fica a gravada');
SELECT pg_temp.rc('a', '{"distance_meters": 6000}');
SELECT pg_temp.ok(pg_temp.issues('conflict') = 1 AND (SELECT data->>'distance_meters' = '6000' FROM public.garmin_activity_issues WHERE user_id = pg_temp.w('integra') AND kind = 'conflict'), 'integridade: a outra versão fica registrada uma vez só');
SELECT pg_temp.ok(pg_temp.rc('a', '{"distance_meters": 5200, "avg_heart_rate": null, "is_manual": true}') = 'updated'
  AND (pg_temp.act('a')).distance_meters = 5200 AND (pg_temp.act('a')).avg_heart_rate = 150 AND (pg_temp.act('a')).is_manual, 'integridade: a editada à mão vence a do relógio e o que ela não traz é mantido');
SELECT pg_temp.ok((SELECT string_agg(data->>'distance_meters', ',' ORDER BY data->>'distance_meters') = '5000,6000' FROM public.garmin_activity_issues WHERE user_id = pg_temp.w('integra') AND kind = 'replaced') AND pg_temp.issues('conflict') = 0, 'integridade: as versões do relógio são preservadas e deixam de ser dúvida');
SELECT pg_temp.ok(pg_temp.rc('a') = 'stale' AND (pg_temp.act('a')).distance_meters = 5200 AND (pg_temp.act('a')).is_manual, 'integridade: aviso antigo do relógio não desfaz a edição');
SELECT pg_temp.ok(pg_temp.rc('a', '{"distance_meters": 5300, "is_manual": true}') = 'conflict' AND (pg_temp.act('a')).distance_meters = 5200, 'integridade: duas edições diferentes são inconsistência');

-- Quatro versões da mesma corrida, nas 24 ordens possíveis: o que vale e o que fica à
-- espera não dependem da ordem.
CREATE TEMP TABLE versions (name text PRIMARY KEY, patch jsonb);
INSERT INTO versions VALUES ('w1', '{"distance_meters": 5000}'), ('w2', '{"distance_meters": 4900}'),
  ('e1', '{"distance_meters": 5400, "is_manual": true}'), ('e2', '{"distance_meters": 5200, "is_manual": true}');
CREATE TEMP TABLE orders AS
SELECT row_number() OVER () AS n, ARRAY[a.name, b.name, c.name, d.name] AS list
FROM versions a, versions b, versions c, versions d
WHERE a.name NOT IN (b.name, c.name, d.name) AND b.name NOT IN (c.name, d.name) AND c.name <> d.name;
SELECT pg_temp.rc('ordem' || o.n, v.patch || jsonb_build_object('started_at', '2027-03-01T10:00Z'::timestamptz + o.n * interval '1 day', 'local_date', '2027-03-01'::date + o.n::integer))
FROM orders o, unnest(o.list) WITH ORDINALITY x(name, i) JOIN versions v USING (name) ORDER BY o.n, x.i;
SELECT pg_temp.ok((SELECT count(*) = 24 AND bool_and(distance_meters = 5200 AND is_manual) FROM public.garmin_runs WHERE user_id = pg_temp.w('integra') AND summary_id LIKE 'ordem%'), 'ordem: 24 ordens, o mesmo valor provisório');
SELECT pg_temp.ok((SELECT count(*) = 24 AND bool_and(known = '4900.00,5000.00,5200.00,5400.00' AND pending = 1) FROM (
  SELECT a.summary_id, string_agg(DISTINCT to_char(COALESCE((i.data->>'distance_meters')::numeric, 0), 'FM9999.00'), ',') || '' AS x,
    (SELECT string_agg(to_char(d, 'FM9999.00'), ',' ORDER BY d) FROM (SELECT a.distance_meters AS d UNION SELECT (j.data->>'distance_meters')::numeric FROM public.garmin_activity_issues j WHERE j.user_id = a.user_id AND j.summary_id = a.summary_id) k) AS known,
    count(*) FILTER (WHERE i.kind = 'conflict') AS pending
  FROM public.garmin_activities a JOIN public.garmin_activity_issues i USING (user_id, summary_id)
  WHERE a.user_id = pg_temp.w('integra') AND a.summary_id LIKE 'ordem%' GROUP BY a.user_id, a.summary_id, a.distance_meters) t), 'ordem: as quatro versões ficam guardadas e só uma pergunta fica aberta');
DELETE FROM public.garmin_activities WHERE user_id = pg_temp.w('integra') AND summary_id LIKE 'ordem%';

-- Fora de ordem: o resultado é o mesmo da ordem certa
SELECT pg_temp.rc('b', '{"started_at": "2027-02-02T10:00Z", "local_date": "2027-02-02", "distance_meters": 5200, "avg_heart_rate": null, "is_manual": true}');
SELECT pg_temp.ok(pg_temp.rc('b', '{"started_at": "2027-02-02T10:00Z", "local_date": "2027-02-02"}') = 'stale'
  AND (pg_temp.act('b')).distance_meters = 5200 AND (pg_temp.act('b')).avg_heart_rate = 150 AND (pg_temp.act('b')).is_manual, 'integridade: fora de ordem chega ao mesmo resultado');

-- Atualização parcial e a mesma atividade com outro resumo
SELECT pg_temp.rc('c', '{"started_at": "2027-02-03T10:00Z", "local_date": "2027-02-03", "distance_meters": null, "activity_id": 77}');
SELECT pg_temp.ok(pg_temp.rc('c', '{"started_at": "2027-02-03T10:00Z", "local_date": "2027-02-03", "avg_heart_rate": null}') = 'updated'
  AND (pg_temp.act('c')).distance_meters = 5000 AND (pg_temp.act('c')).avg_heart_rate = 150 AND (pg_temp.act('c')).activity_id = 77, 'integridade: atualização parcial só completa');
SELECT pg_temp.ok(pg_temp.rc('c2', '{"started_at": "2027-02-03T10:00Z", "local_date": "2027-02-03", "activity_id": 77}') = 'duplicate' AND pg_temp.act('c2') IS NULL, 'integridade: a mesma atividade com outro resumo não duplica');
SELECT pg_temp.rc('c', '{"activity_id": 77}', 'vizinha');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM public.garmin_activities WHERE user_id = pg_temp.w('vizinha')) AND (pg_temp.act('c')).local_date = '2027-02-03', 'integridade: o mesmo identificador em outro atleta é outra corrida');

-- Compostas: partes e principal nunca contam juntas, em qualquer ordem
CREATE FUNCTION pg_temp.part(_id text, _parent text, _start text, _day text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.rc(_id, jsonb_build_object('parent_summary_id', _parent, 'activity_id', 88, 'started_at', _day || 'T' || _start || 'Z', 'local_date', _day, 'duration_seconds', 900, 'distance_meters', 2500)) $$;
CREATE FUNCTION pg_temp.whole(_id text, _day text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.rc(_id, jsonb_build_object('is_parent', true, 'activity_id', 88, 'started_at', _day || 'T10:00Z', 'local_date', _day)) $$;
CREATE FUNCTION pg_temp.counted(_day date) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(summary_id, ',' ORDER BY summary_id) FROM public.garmin_activities WHERE user_id = pg_temp.w('integra') AND local_date = _day AND counted $$;
SELECT pg_temp.whole('p1', '2027-02-04');
SELECT pg_temp.ok(pg_temp.counted('2027-02-04') = 'p1', 'compostas: sem as partes, conta a principal');
SELECT public.garmin_link_run(pg_temp.w('integra'), 'p1', 'plan:10km:2027-02-04:T1', '{"name":"x"}', NULL, false);
SELECT pg_temp.part('p1a', 'p1', '10:00', '2027-02-04'), pg_temp.part('p1b', 'p1', '10:15', '2027-02-04');
SELECT pg_temp.ok(pg_temp.counted('2027-02-04') = 'p1a,p1b', 'compostas: principal antes das partes');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.garmin_run_links WHERE user_id = pg_temp.w('integra')), 'compostas: o vínculo automático da principal é solto');
SELECT pg_temp.part('p2a', 'p2', '10:00', '2027-02-05'), pg_temp.part('p2b', 'p2', '10:15', '2027-02-05');
SELECT pg_temp.whole('p2', '2027-02-05'), pg_temp.whole('p2', '2027-02-05');
SELECT pg_temp.ok(pg_temp.counted('2027-02-05') = 'p2a,p2b', 'compostas: partes antes da principal');
SELECT pg_temp.whole('p3', '2027-02-06');
SELECT public.garmin_link_run(pg_temp.w('integra'), 'p3', 'plan:10km:2027-02-06:T1', '{"name":"x"}', pg_temp.w('integra'), true);
SELECT pg_temp.part('p3a', 'p3', '10:00', '2027-02-06'), pg_temp.part('p3b', 'p3', '10:15', '2027-02-06');
SELECT pg_temp.ok(pg_temp.counted('2027-02-06') = 'p3' AND EXISTS (SELECT 1 FROM public.garmin_run_links WHERE user_id = pg_temp.w('integra') AND summary_id = 'p3'), 'compostas: a escolha feita à mão na principal é respeitada');
SELECT pg_temp.ok(pg_temp.issues('overlap') = 0, 'compostas: principal e partes não são sobreposição');

-- Dois aparelhos
SELECT pg_temp.rc('d1', '{"started_at": "2027-02-08T10:00Z", "local_date": "2027-02-08", "activity_id": 91}'),
       pg_temp.rc('d2', '{"started_at": "2027-02-08T10:01Z", "local_date": "2027-02-08", "activity_id": 92, "distance_meters": 5050}'),
       pg_temp.rc('d3', '{"started_at": "2027-02-08T18:00Z", "local_date": "2027-02-08", "activity_id": 93}');
SELECT pg_temp.rc('d1', '{"started_at": "2027-02-08T10:00Z", "local_date": "2027-02-08", "activity_id": 91}');
SELECT pg_temp.ok(pg_temp.counted('2027-02-08') = 'd1,d2,d3' AND pg_temp.issues('overlap') = 1, 'integridade: mesmo horário em dois aparelhos fica registrado, sem apagar nada');

-- Vínculo: a pessoa vence o automático; entre duas pessoas, vale a primeira
CREATE FUNCTION pg_temp.li(_run text, _manual boolean) RETURNS boolean LANGUAGE sql AS $$
  SELECT public.garmin_link_run(pg_temp.w('integra'), _run, 'plan:10km:2027-02-08:T2', '{"name":"x"}', NULL, _manual) $$;
SELECT pg_temp.ok(pg_temp.li('d1', false) AND NOT pg_temp.li('d3', false) AND pg_temp.li('d3', true) AND NOT pg_temp.li('d1', true) AND NOT pg_temp.li('d1', false), 'vínculos: a escolha da pessoa vence o automático');
SELECT pg_temp.ok(NOT pg_temp.li('inexistente', true) AND (SELECT summary_id = 'd3' FROM public.garmin_run_links WHERE user_id = pg_temp.w('integra') AND workout_ref LIKE '%:T2'), 'vínculos: falhar não desfaz o que existe');

-- Detalhes
CREATE FUNCTION pg_temp.det(_details jsonb) RETURNS text LANGUAGE sql AS $$
  SELECT public.garmin_receive_run_details(pg_temp.w('integra'), '2027-02-08T10:00Z', _details) $$;
SELECT pg_temp.ok(pg_temp.det('{}') = 'not_allowed', 'detalhes: sem o aceite não grava');
INSERT INTO public.garmin_consents (user_id, purpose, document_version) VALUES (pg_temp.w('integra'), 'activity_details', 't');
SELECT pg_temp.ok(pg_temp.det('{"step":5,"curves":{"speed":[3,3]},"laps":[]}') = 'saved' AND pg_temp.det('{"step":5,"curves":{"speed":[3,3]},"laps":[]}') = 'duplicate', 'detalhes: repetir não muda nada');
SELECT pg_temp.ok(pg_temp.det('{"step":5,"curves":{"speed":[3,3,3],"heartRate":[1,1,1]},"laps":[],"splits":[{}]}') = 'updated', 'detalhes: o mais completo entra');
SELECT pg_temp.ok(pg_temp.det('{"step":5,"curves":{"speed":[3,3]},"laps":[]}') = 'stale', 'detalhes: o menos completo não volta');
SELECT pg_temp.ok(pg_temp.det('{"step":5,"curves":{"speed":[4,3,3],"heartRate":[1,1,1]},"laps":[],"splits":[{}]}') = 'conflict' AND pg_temp.issues('details') = 1
  AND (SELECT details->'curves'->'speed'->>0 = '3' FROM public.garmin_run_details WHERE user_id = pg_temp.w('integra')), 'detalhes: na dúvida fica o gravado');
SELECT pg_temp.ok(pg_temp.rc('d1', '{"started_at": "2027-02-08T10:00Z", "local_date": "2027-02-08", "activity_id": 91, "calories": 300, "max_speed": 4.15234567}') = 'updated' AND (pg_temp.act('d1')).calories = 300, 'integridade: com o aceite, os extras completam a corrida');
SELECT pg_temp.ok(pg_temp.rc('d1', '{"started_at": "2027-02-08T10:00Z", "local_date": "2027-02-08", "calories": 300, "max_speed": 4.15234567}') = 'duplicate', 'integridade: o arredondamento do banco não vira diferença');
SELECT pg_temp.ok(pg_temp.rc('d1', '{"started_at": "2027-02-08T10:00Z", "local_date": "2027-02-08", "calories": 310}') = 'conflict' AND (pg_temp.act('d1')).calories = 300, 'integridade: extra diferente não substitui');
SELECT pg_temp.ok((SELECT changed = '{calories}' AND data = '{"changed": ["calories"]}' FROM public.garmin_activity_issues WHERE user_id = pg_temp.w('integra') AND summary_id = 'd1' AND kind = 'details' AND changed <> '{}'), 'integridade: extra diferente é registrado só pelo nome do campo');
SELECT pg_temp.rc('d1', '{"started_at": "2027-02-08T09:58Z", "local_date": "2027-02-08", "activity_id": 91, "is_manual": true}');
SELECT pg_temp.ok((SELECT started_at = '2027-02-08T09:58Z' FROM public.garmin_run_details WHERE user_id = pg_temp.w('integra')), 'detalhes: acompanham a correção do horário');

-- Acesso
SELECT pg_temp.ok((SELECT count(*) = 2 FROM public.garmin_recent_runs(pg_temp.w('treinador'), '2027-02-04') r WHERE r.athlete_id = pg_temp.w('integra') AND r.local_date = '2027-02-04'), 'acesso: a lista do treinador mostra só o que conta');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM unnest(ARRAY['dono_b', 'colega', 'vizinha', 'admin']) n, public.garmin_recent_runs(pg_temp.w(n), '2027-01-01') r WHERE r.athlete_id = pg_temp.w('integra')), 'acesso: outra assessoria, colega sem vínculo, outro atleta e admin não veem');
SELECT pg_temp.ok(pg_temp.run_as(r, pg_temp.w('integra'), 'SELECT count(*) FROM public.garmin_activity_issues') = 'erro:42501', 'acesso: ' || r || ' não lê as inconsistências')
FROM unnest(ARRAY['anon', 'authenticated']) r;
SELECT pg_temp.ok(pg_temp.run_as(r, pg_temp.w('integra'), format('SELECT public.garmin_receive_activity(%L, ''{}'')', pg_temp.w('integra'))) = 'erro:42501'
  AND pg_temp.run_as(r, pg_temp.w('integra'), format('SELECT public.garmin_receive_run_details(%L, now(), ''{}'')', pg_temp.w('integra'))) = 'erro:42501'
  AND pg_temp.run_as(r, pg_temp.w('integra'), format('SELECT public.garmin_link_run(%L, ''a'', NULL, NULL, NULL, true)', pg_temp.w('integra'))) = 'erro:42501', 'acesso: ' || r || ' não grava corridas nem vínculos')
FROM unnest(ARRAY['anon', 'authenticated']) r;
SELECT pg_temp.ok(pg_temp.run_as('service_role', NULL, format('SELECT public.garmin_receive_activity(%L, ''{"summary_id":"s","activity_type":"RUNNING","started_at":"2027-02-20T10:00Z","local_date":"2027-02-20","duration_seconds":60}'')', pg_temp.w('integra'))) = 'saved', 'acesso: o backend consegue gravar');
SELECT pg_temp.ok((SELECT bool_and(relrowsecurity) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname LIKE 'garmin%'), 'acesso: todas as tabelas garmin_* têm RLS ligada');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace, unnest(ARRAY['anon', 'authenticated']) r
  WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname LIKE 'garmin%' AND has_table_privilege(r, c.oid, 'SELECT, INSERT, UPDATE, DELETE')
    -- O atleta lê os próprios consentimentos e autorizações (política por auth.uid()).
    AND NOT (r = 'authenticated' AND c.relname IN ('garmin_consents', 'garmin_company_authorizations')
      AND NOT has_table_privilege(r, c.oid, 'INSERT, UPDATE, DELETE'))), 'acesso: do navegador, só o atleta lê os próprios consentimentos');

UPDATE public.garmin_consents SET revoked_at = GREATEST(now(), granted_at) WHERE user_id = pg_temp.w('integra') AND purpose = 'activities' AND revoked_at IS NULL;
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.garmin_activities WHERE user_id = pg_temp.w('integra')) AND NOT EXISTS (SELECT 1 FROM public.garmin_activity_issues WHERE user_id = pg_temp.w('integra')) AND NOT EXISTS (SELECT 1 FROM public.garmin_run_details WHERE user_id = pg_temp.w('integra')), 'privacidade: retirar o consentimento apaga corridas, versões e detalhes');
SELECT pg_temp.ok(EXISTS (SELECT 1 FROM public.garmin_activities WHERE user_id = pg_temp.w('vizinha')), 'privacidade: outro atleta não é afetado');
INSERT INTO public.garmin_send_log (user_id, workout_date, workout_key, operation, result, duration_ms) VALUES (pg_temp.w('integra'), '2027-02-01', 'T1', 'send', 'accepted', 1);
UPDATE public.garmin_connections SET status = 'disconnected', access_token_enc = NULL, refresh_token_enc = NULL, disconnected_at = now() WHERE user_id = pg_temp.w('integra');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.garmin_send_log WHERE user_id = pg_temp.w('integra')), 'privacidade: desconectar apaga o histórico de envios');
