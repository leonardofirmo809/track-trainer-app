-- Executado por scripts/verify-garmin-phase1.mjs logo após garmin_phase1.sql,
-- na mesma transação (ROLLBACK no fim). Dados fictícios.
-- Isolamento: duas assessorias, um atleta autorizado em cada.
TRUNCATE u;
INSERT INTO u (name) VALUES ('atleta_a'), ('atleta_b'), ('dono_a'), ('dono_b'), ('coach_a'), ('coach_b'),
  ('emp_a'), ('emp_b');
INSERT INTO auth.users (id, email, raw_user_meta_data)
  SELECT id, name || '-ciclo@example.test', '{"created_by_admin": true}' FROM u WHERE name NOT LIKE 'emp%';
INSERT INTO public.companies (id, name, status, plan, billing_cycle, expires_at)
  SELECT id, name, 'active', (enum_range(NULL::public.company_plan))[1],
         (enum_range(NULL::public.company_billing_cycle))[1], now() + interval '30 days'
  FROM u WHERE name LIKE 'emp%';
DELETE FROM public.company_members WHERE user_id IN (SELECT id FROM u);
INSERT INTO public.company_members (company_id, user_id, role, can_manage_training)
  SELECT pg_temp.id('emp_' || x), pg_temp.id('dono_' || x), 'owner'::public.company_role, true FROM unnest(ARRAY['a', 'b']) x
  UNION ALL
  SELECT pg_temp.id('emp_' || x), pg_temp.id('coach_' || x), 'coach', false FROM unnest(ARRAY['a', 'b']) x;
INSERT INTO public.students (full_name, user_id, coach_id, company_id)
  SELECT 'Atleta ' || x, pg_temp.id('atleta_' || x), pg_temp.id('coach_' || x), pg_temp.id('emp_' || x) FROM unnest(ARRAY['a', 'b']) x;
INSERT INTO public.garmin_connections (user_id, garmin_user_id, access_token_enc, refresh_token_enc)
  SELECT pg_temp.id('atleta_' || x), 'garmin-ciclo-' || x, 'v1.aa.bb', 'v1.cc.' || x FROM unnest(ARRAY['a', 'b']) x;
INSERT INTO public.garmin_consents (user_id, purpose, document_version)
  SELECT pg_temp.id('atleta_' || x), 'activities', 'teste' FROM unnest(ARRAY['a', 'b']) x;
INSERT INTO public.garmin_company_authorizations (user_id, company_id)
  SELECT pg_temp.id('atleta_' || x), pg_temp.id('emp_' || x) FROM unnest(ARRAY['a', 'b']) x;
INSERT INTO public.garmin_audit_events (user_id, event, source)
  SELECT pg_temp.id('atleta_' || x), 'connected', 'athlete' FROM unnest(ARRAY['a', 'b']) x;

SELECT pg_temp.ok(
  public.garmin_user_can_view(pg_temp.id(p || '_' || v), pg_temp.id('atleta_' || a), 'activities') = (v = a),
  format('%s_%s %s atleta_%s', p, v, CASE WHEN v = a THEN 'vê' ELSE 'não vê' END, a))
FROM unnest(ARRAY['dono', 'coach', 'atleta']) p, unnest(ARRAY['a', 'b']) v, unnest(ARRAY['a', 'b']) a;

-- Pela API, ninguém alcança tokens, auditoria nem as funções de encerramento.
SELECT pg_temp.ok(pg_temp.run_as(r, pg_temp.id('dono_a'), q) = 'erro:42501', format('%s: %s negado', r, n))
FROM unnest(ARRAY['anon', 'authenticated']) r, (VALUES
  ('ler conexões', 'SELECT count(*)::text FROM public.garmin_connections'),
  ('ler auditoria', 'SELECT count(*)::text FROM public.garmin_audit_events'),
  ('gravar auditoria', 'INSERT INTO public.garmin_audit_events (user_id, event, source) VALUES (auth.uid(), ''connected'', ''athlete'') RETURNING ''x'''),
  ('pedir desconexão', format('SELECT public.garmin_request_disconnect(%L)::text', pg_temp.id('atleta_b'))),
  ('encerrar conexão', format('SELECT public.garmin_finish_disconnect(%L, ''athlete'', NULL)::text', pg_temp.id('atleta_b')))) t(n, q);
SELECT pg_temp.ok(pg_temp.run_as('authenticated', pg_temp.id('dono_a'), 'SELECT count(*)::text FROM public.' || t) = '0', 'assessoria não lê ' || t)
FROM unnest(ARRAY['garmin_consents', 'garmin_company_authorizations']) t;
SELECT pg_temp.ok(pg_temp.run_as('service_role', NULL, q) = 'erro:42501', 'auditoria é só acréscimo: ' || n)
FROM (VALUES ('UPDATE', 'UPDATE public.garmin_audit_events SET source = ''system'' RETURNING ''x'''),
             ('DELETE', 'DELETE FROM public.garmin_audit_events RETURNING ''x''')) t(n, q);
SELECT pg_temp.fails(format('INSERT INTO public.garmin_audit_events (user_id, event, source) VALUES (%L, ''token=abc'', ''system'')', pg_temp.id('atleta_a')),
  '23514', 'auditoria recusa texto livre');

-- Desconectar A corta o acesso na hora e não encosta em B.
SELECT pg_temp.ok(pg_temp.run_as('service_role', NULL, format('SELECT public.garmin_request_disconnect(%L)::text', pg_temp.id('atleta_a'))) = 'true', 'backend pede a desconexão');
SELECT pg_temp.ok(NOT public.garmin_user_can_view(pg_temp.id(w), pg_temp.id('atleta_a'), 'activities'), w || ' perde o acesso na hora')
FROM unnest(ARRAY['dono_a', 'coach_a']) w;
SELECT pg_temp.ok((SELECT status = 'suspended' AND refresh_token_enc IS NOT NULL FROM public.garmin_connections WHERE user_id = pg_temp.id('atleta_a')), 'tokens ficam até a Garmin confirmar');
SELECT pg_temp.ok(NOT public.garmin_finish_disconnect(pg_temp.id('atleta_a'), 'token_invalid', 'v1.outro.token'), 'falha de token antigo não encerra a conexão atual');
SELECT pg_temp.ok(public.garmin_finish_disconnect(pg_temp.id('atleta_a'), 'athlete', 'v1.cc.a'), 'encerra com o token atual');
SELECT pg_temp.ok((SELECT status = 'disconnected' AND access_token_enc IS NULL AND refresh_token_enc IS NULL AND permissions = '{}' FROM public.garmin_connections WHERE user_id = pg_temp.id('atleta_a')), 'tokens apagados');
SELECT pg_temp.ok(NOT public.garmin_finish_disconnect(pg_temp.id('atleta_a'), 'garmin', NULL), 'encerrar de novo não faz nada');
SELECT pg_temp.ok((SELECT status = 'connected' FROM public.garmin_connections WHERE user_id = pg_temp.id('atleta_b'))
  AND public.garmin_user_can_view(pg_temp.id('dono_b'), pg_temp.id('atleta_b'), 'activities'), 'assessoria B segue intacta');

DELETE FROM auth.users WHERE id = pg_temp.id('atleta_a');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.garmin_audit_events WHERE user_id = pg_temp.id('atleta_a')), 'excluir o usuário apaga a auditoria');
SELECT pg_temp.ok(true, 'FIM');
