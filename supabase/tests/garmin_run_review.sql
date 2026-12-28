-- Continua a transação de garmin_integrity.sql (pessoas e pg_temp.*), com atleta próprio.
INSERT INTO w (name) VALUES ('revista');
INSERT INTO auth.users (id, email, raw_user_meta_data)
VALUES (pg_temp.w('revista'), 'revista-' || pg_temp.w('revista') || '@example.test', '{"signup_type":"runner"}');
INSERT INTO public.students (full_name, user_id, coach_id, company_id)
VALUES ('Revista', pg_temp.w('revista'), pg_temp.w('treinador'), pg_temp.w('emp'));
INSERT INTO public.garmin_connections (user_id, garmin_user_id, status, access_token_enc, refresh_token_enc)
VALUES (pg_temp.w('revista'), 'g-' || pg_temp.w('revista'), 'connected', 'v1.a.b', 'v1.a.b');
INSERT INTO public.garmin_company_authorizations (user_id, company_id, purpose) VALUES (pg_temp.w('revista'), pg_temp.w('emp'), 'data');
INSERT INTO public.garmin_consents (user_id, purpose, document_version) VALUES (pg_temp.w('revista'), 'activities', 't');
CREATE FUNCTION pg_temp.rv(_id text, _day text, _patch jsonb DEFAULT '{}') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.rc(_id, jsonb_build_object('started_at', _day || 'T10:00Z', 'local_date', _day) || _patch, 'revista') $$;
CREATE FUNCTION pg_temp.eff(_id text) RETURNS public.garmin_runs LANGUAGE sql AS $$
  SELECT r FROM public.garmin_runs r WHERE user_id = pg_temp.w('revista') AND summary_id = _id $$;
CREATE FUNCTION pg_temp.dec(_kind text, _decision text, _run text, _other text DEFAULT NULL, _issue bigint DEFAULT NULL, _ref text DEFAULT NULL, _by text DEFAULT 'treinador') RETURNS text LANGUAGE sql AS $$
  SELECT public.garmin_decide_run(pg_temp.w('revista'), pg_temp.w(_by), _kind, _decision, _run, _other, _issue, _ref, CASE WHEN _ref IS NOT NULL THEN '{"name":"Treino X","date":"2027-04-02"}'::jsonb END)->>'result' $$;
CREATE FUNCTION pg_temp.undo_last(_by text DEFAULT 'treinador') RETURNS text LANGUAGE sql AS $$
  SELECT public.garmin_undo_decision(pg_temp.w('revista'), pg_temp.w(_by), (SELECT max(id) FROM public.garmin_run_decisions WHERE user_id = pg_temp.w('revista') AND undone_at IS NULL))->>'result' $$;
CREATE FUNCTION pg_temp.issue(_id text, _meters numeric) RETURNS bigint LANGUAGE sql AS $$
  SELECT id FROM public.garmin_activity_issues WHERE user_id = pg_temp.w('revista') AND summary_id = _id AND kind = 'conflict' AND (data->>'distance_meters')::numeric = _meters $$;
CREATE FUNCTION pg_temp.open_issues(_viewer text, _student text DEFAULT NULL) RETURNS bigint LANGUAGE sql AS $$
  SELECT jsonb_array_length(public.garmin_review(pg_temp.w(_viewer), (SELECT id FROM public.students WHERE user_id = pg_temp.w(_student)), '2027-01-01', '2027-01-01')->'issues')
$$;
CREATE FUNCTION pg_temp.original(_id text) RETURNS text LANGUAGE sql AS $$
  SELECT md5(a::text) FROM public.garmin_activities a WHERE user_id = pg_temp.w('revista') AND summary_id = _id $$;

-- Versões: escolher, novo aviso, desfazer
SELECT pg_temp.rv('v', '2027-04-01', '{"is_manual": true}'), pg_temp.rv('v', '2027-04-01', '{"is_manual": true, "distance_meters": 5400}');
CREATE TEMP TABLE orig AS SELECT pg_temp.original('v') AS h;
SELECT pg_temp.ok((pg_temp.eff('v')).distance_meters = 5000 AND pg_temp.open_issues('treinador') = 1 AND pg_temp.open_issues('revista', 'revista') = 1, 'revisão: versões em dúvida aparecem para o treinador e para o atleta');
SELECT pg_temp.ok(pg_temp.dec('versions', 'later', 'v') = 'ok', 'revisão: deixar para depois');
SELECT pg_temp.ok((SELECT state = 'later' FROM public.garmin_activity_issues WHERE id = pg_temp.issue('v', 5400)) AND pg_temp.open_issues('treinador') = 1, 'revisão: para depois continua na lista');
SELECT pg_temp.ok(pg_temp.dec('versions', 'version', 'v', NULL, 999999999) = 'unavailable', 'revisão: versão inexistente é recusada');
SELECT pg_temp.ok(pg_temp.dec('versions', 'version', 'v', NULL, pg_temp.issue('v', 5400)) = 'ok', 'revisão: escolher a outra versão');
SELECT pg_temp.ok((pg_temp.eff('v')).distance_meters = 5400 AND pg_temp.open_issues('treinador') = 0 AND pg_temp.original('v') = (SELECT h FROM orig), 'revisão: a escolhida vale e o dado original não muda');
SELECT pg_temp.ok(pg_temp.dec('versions', 'version', 'v') = 'already', 'revisão: duas pessoas não resolvem a mesma pergunta');
SELECT pg_temp.ok(pg_temp.rv('v', '2027-04-01', '{"is_manual": true}') = 'duplicate' AND pg_temp.rv('v', '2027-04-01', '{"is_manual": true, "distance_meters": 5400}') = 'duplicate' AND pg_temp.rv('v', '2027-04-01') = 'duplicate' AND (pg_temp.eff('v')).distance_meters = 5400 AND pg_temp.open_issues('treinador') = 0, 'revisão: avisos repetidos não desfazem nem reabrem');
SELECT pg_temp.ok(pg_temp.rv('v', '2027-04-01', '{"is_manual": true, "distance_meters": 3000}') = 'conflict' AND (pg_temp.eff('v')).distance_meters = 5400 AND pg_temp.open_issues('treinador') = 1, 'revisão: versão nova vira pergunta e a decisão continua valendo');
SELECT pg_temp.ok(pg_temp.undo_last() = 'ok' AND (pg_temp.eff('v')).distance_meters = 3000 AND pg_temp.original('v') = (SELECT h FROM orig), 'revisão: desfazer devolve a pergunta');

-- Ficar com a do relógio também resiste à edição que chega depois
SELECT pg_temp.rv('p', '2027-04-10'), pg_temp.rv('p', '2027-04-10', '{"distance_meters": 5100}');
SELECT pg_temp.ok(pg_temp.dec('versions', 'version', 'p') = 'ok' AND pg_temp.rv('p', '2027-04-10', '{"distance_meters": 9000, "is_manual": true}') = 'conflict' AND (pg_temp.eff('p')).distance_meters = 5000, 'revisão: edição posterior não troca a versão escolhida');

-- Duas corridas no mesmo horário
SELECT pg_temp.rv('o1', '2027-04-02'), pg_temp.rv('o2', '2027-04-02', '{"distance_meters": 5050}');
CREATE FUNCTION pg_temp.lnk(_run text) RETURNS text LANGUAGE sql AS $$
  SELECT COALESCE((SELECT COALESCE(workout_ref, 'nenhum') || CASE WHEN is_manual THEN ':m' ELSE ':a' END FROM public.garmin_run_links WHERE user_id = pg_temp.w('revista') AND summary_id = _run), '-') $$;
SELECT pg_temp.ok(pg_temp.dec('link', 'link', 'o2', NULL, NULL, 'plan:10km:2027-04-02:T1') = 'ok' AND pg_temp.lnk('o2') = 'plan:10km:2027-04-02:T1:m', 'revisão: corrigir o vínculo');
SELECT pg_temp.ok(pg_temp.dec('overlap', 'keep_one', 'o1', 'o2') = 'ok', 'revisão: ficar com uma');
SELECT pg_temp.ok((pg_temp.eff('o1')).counted AND NOT (pg_temp.eff('o2')).counted AND EXISTS (SELECT 1 FROM public.garmin_activities WHERE user_id = pg_temp.w('revista') AND summary_id = 'o2'), 'revisão: a outra sai dos indicadores sem ser apagada');
SELECT pg_temp.ok(pg_temp.lnk('o1') = 'plan:10km:2027-04-02:T1:m' AND pg_temp.lnk('o2') = '-', 'revisão: o treino ligado à mão passa para a que vale');
SELECT pg_temp.rv('o2', '2027-04-02', '{"distance_meters": 5070, "is_manual": true}');
SELECT pg_temp.ok(NOT (pg_temp.eff('o2')).counted AND (SELECT count(*) = 1 FROM public.garmin_recent_runs(pg_temp.w('treinador'), '2027-04-02') r WHERE r.athlete_id = pg_temp.w('revista') AND r.local_date = '2027-04-02'), 'revisão: aviso novo não traz de volta a corrida descartada');
SELECT pg_temp.ok(pg_temp.undo_last() = 'ok' AND (pg_temp.eff('o2')).counted AND pg_temp.lnk('o2') = 'plan:10km:2027-04-02:T1:m' AND pg_temp.lnk('o1') = '-', 'revisão: desfazer devolve a corrida e o vínculo');
SELECT pg_temp.ok(pg_temp.dec('overlap', 'keep_both', 'o1', 'o2') = 'ok' AND pg_temp.dec('overlap', 'keep_one', 'o2', 'o1') = 'already' AND (pg_temp.eff('o1')).counted AND (pg_temp.eff('o2')).counted, 'revisão: manter as duas');

-- Fora dos indicadores, vínculo e ordem de desfazer
SELECT pg_temp.rv('d', '2027-04-05'), pg_temp.rv('e', '2027-04-05', '{"started_at": "2027-04-05T18:00Z"}');
SELECT public.garmin_link_run(pg_temp.w('revista'), 'd', 'plan:10km:2027-04-02:T2', '{"name":"x"}', NULL, false);
SELECT pg_temp.ok(pg_temp.dec('link', 'link', 'e', NULL, NULL, 'plan:10km:2027-04-02:T2') = 'ok' AND pg_temp.lnk('d') = '-' AND pg_temp.undo_last() = 'ok' AND pg_temp.lnk('d') = 'plan:10km:2027-04-02:T2:a' AND pg_temp.lnk('e') = '-', 'revisão: desfazer devolve o vínculo automático da outra corrida');
SELECT pg_temp.ok(pg_temp.dec('run', 'discard', 'd') = 'ok' AND NOT (pg_temp.eff('d')).counted AND pg_temp.lnk('d') = '-' AND pg_temp.dec('run', 'discard', 'd') = 'unavailable', 'revisão: não contar uma corrida');
SELECT public.garmin_link_run(pg_temp.w('revista'), 'e', 'plan:10km:2027-04-02:T2', '{"name":"x"}', pg_temp.w('treinador'), true);
SELECT pg_temp.ok((SELECT public.garmin_undo_decision(pg_temp.w('revista'), pg_temp.w('treinador'), max(id)) = '{"result": "ok", "partial": true}' FROM public.garmin_run_decisions WHERE user_id = pg_temp.w('revista')) AND (pg_temp.eff('d')).counted AND pg_temp.lnk('e') = 'plan:10km:2027-04-02:T2:m', 'revisão: desfazer não toma o treino que outra corrida recebeu');
SELECT pg_temp.dec('link', 'link', 'd', NULL, NULL, 'plan:10km:2027-04-02:T3'), pg_temp.dec('run', 'discard', 'd');
SELECT pg_temp.ok((SELECT public.garmin_undo_decision(pg_temp.w('revista'), pg_temp.w('treinador'), max(id))->>'result' = 'changed' FROM public.garmin_run_decisions WHERE user_id = pg_temp.w('revista') AND decision = 'link' AND undone_at IS NULL), 'revisão: a decisão mais nova precisa ser desfeita antes');
SELECT pg_temp.ok(pg_temp.undo_last() = 'ok' AND pg_temp.undo_last() = 'ok' AND pg_temp.lnk('d') = '-', 'revisão: desfazer na ordem');

-- Histórico
SELECT pg_temp.ok((SELECT bool_and(decided_by = pg_temp.w('treinador') AND decided_at IS NOT NULL AND (undone_at IS NULL) = (undone_by IS NULL)) AND count(*) > 8 FROM public.garmin_run_decisions WHERE user_id = pg_temp.w('revista')), 'histórico: quem, quando e o que ficam registrados, inclusive o desfeito');
SELECT pg_temp.ok(pg_temp.run_as('service_role', NULL, 'DELETE FROM public.garmin_run_decisions') = 'erro:42501', 'histórico: nem o backend apaga decisões');

-- Isolamento
SELECT pg_temp.ok(pg_temp.dec('run', 'discard', 'e', NULL, NULL, NULL, n) = 'not_allowed' AND pg_temp.undo_last(n) = 'not_allowed' AND pg_temp.open_issues(n) = 0 AND pg_temp.open_issues(n, 'revista') = 0, 'isolamento: ' || n || ' não vê, não decide nem desfaz')
FROM unnest(ARRAY['dono_b', 'colega', 'vizinha', 'admin']) n;
SELECT pg_temp.ok((pg_temp.eff('e')).counted, 'isolamento: nada mudou depois das tentativas');
SELECT pg_temp.ok((SELECT bool_and(NOT (i->'run') ? 'startedAt' AND NOT (i->'run') ? 'device') FROM jsonb_array_elements(public.garmin_review(pg_temp.w('treinador'), NULL, '2027-01-01', '2027-01-01')->'issues') i), 'privacidade: sem o aceite dos detalhes, o treinador não recebe horário nem aparelho');
SELECT pg_temp.ok(pg_temp.run_as(r, pg_temp.w('revista'), 'SELECT count(*) FROM public.' || t) = 'erro:42501', 'acesso: ' || r || ' não lê ' || t)
FROM unnest(ARRAY['anon', 'authenticated']) r, unnest(ARRAY['garmin_run_decisions', 'garmin_run_choices', 'garmin_runs']) t;
SELECT pg_temp.ok(pg_temp.run_as(r, pg_temp.w('revista'), format('SELECT public.garmin_review(%1$L, NULL, now()::date, now()::date)', pg_temp.w('revista'))) = 'erro:42501'
  AND pg_temp.run_as(r, pg_temp.w('revista'), format('SELECT public.garmin_decide_run(%1$L, %1$L, ''run'', ''discard'', ''e'')', pg_temp.w('revista'))) = 'erro:42501'
  AND pg_temp.run_as(r, pg_temp.w('revista'), format('SELECT public.garmin_undo_decision(%1$L, %1$L, 1)', pg_temp.w('revista'))) = 'erro:42501', 'acesso: ' || r || ' não chama a revisão direto')
FROM unnest(ARRAY['anon', 'authenticated']) r;
SELECT pg_temp.ok(pg_temp.run_as('service_role', NULL, format('SELECT public.garmin_decide_run(%L, %L, ''run'', ''discard'', ''e'')->>''result''', pg_temp.w('revista'), pg_temp.w('treinador'))) = 'ok', 'acesso: o backend consegue decidir');

UPDATE public.garmin_company_authorizations SET revoked_at = GREATEST(now(), granted_at) WHERE user_id = pg_temp.w('revista') AND revoked_at IS NULL;
SELECT pg_temp.ok(pg_temp.open_issues('treinador') = 0 AND pg_temp.undo_last() = 'not_allowed' AND pg_temp.open_issues('revista', 'revista') > 0, 'privacidade: sem a permissão do atleta, o treinador deixa de ver e decidir');
UPDATE public.garmin_consents SET revoked_at = GREATEST(now(), granted_at) WHERE user_id = pg_temp.w('revista') AND revoked_at IS NULL;
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.garmin_run_decisions WHERE user_id = pg_temp.w('revista')) AND NOT EXISTS (SELECT 1 FROM public.garmin_run_choices WHERE user_id = pg_temp.w('revista')), 'privacidade: retirar o consentimento apaga decisões e escolhas');
