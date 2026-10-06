-- Corrige a ausência de GRANTs de tabela para anon/authenticated/service_role
-- no schema public — encontrada ao rodar os testes de RLS reais contra um
-- `supabase db reset` local pela primeira vez nesta base de código.
--
-- Diagnóstico (não é bug de nenhuma migration específica, nem do script de
-- teste — é uma diferença real entre o CLI local e a plataforma hospedada):
--
--   `\ddp` no Postgres local mostra dois ALTER DEFAULT PRIVILEGES distintos
--   para o schema public, um por role "dono" dos objetos:
--     - defaclrole=supabase_admin: concede arwdDxtm (tudo) a
--       anon/authenticated/service_role — mas só vale para tabelas CRIADAS
--       PELO PRÓPRIO supabase_admin (objetos internos do bootstrap do CLI).
--     - defaclrole=postgres: concede apenas Dxtm (TRUNCATE/REFERENCES/
--       TRIGGER/MAINTAIN) a anon/authenticated/service_role — sem
--       SELECT/INSERT/UPDATE/DELETE. TODAS as migrations deste projeto rodam
--       como `postgres`, então TODA tabela criada por uma migration nossa
--       (companies, students, training_plans, company_plan_history, etc.)
--       herda essa segunda ACL, muito mais restritiva.
--
--   Nenhuma migration deste projeto definia isso (grep confirmado — zero
--   ocorrências de ALTER DEFAULT PRIVILEGES em supabase/migrations/ antes
--   desta). O default restritivo vem inteiramente do bootstrap interno do
--   Supabase CLI local ("Seeding globals from roles.sql..." no
--   `db reset`), não deste repositório.
--
--   A única tabela que já funcionava localmente sem GRANT manual era
--   coach_applications, porque sua própria migration
--   (20260617131420_...sql) já concedia explicitamente
--   `GRANT SELECT, INSERT ON coach_applications TO authenticated` e
--   `GRANT ALL ON coach_applications TO service_role`. Todas as demais
--   tabelas (companies, company_members, students, training_plans, tests,
--   company_plan_history, user_roles, coach_invites, profiles, ...) nunca
--   tiveram essa concessão — e por isso qualquer teste real via PostgREST
--   (authenticated/anon) ou via client de service role falha com
--   "permission denied for table X" antes mesmo de a RLS ser avaliada.
--
-- Por que corrigir com um GRANT amplo (SELECT/INSERT/UPDATE/DELETE), e não
-- tabela por tabela/operação por operação:
--
--   1. RLS já é o único limite de segurança realmente aplicado neste
--      schema — toda tabela de dados tem RLS habilitado com policies reais
--      por papel (confirmado em todas as migrations anteriores). Um GRANT
--      de tabela mais amplo não contorna nenhuma policy: a RLS continua
--      filtrando linha a linha exatamente como já filtra hoje.
--   2. service_role já tem BYPASSRLS=true no papel (verificado
--      diretamente: `SELECT rolbypassrls FROM pg_roles`) — ou seja, para
--      service_role, um GRANT de tabela restrito nunca foi uma barreira de
--      segurança real, só um acidente de bootstrap que quebra todo código
--      server-side (supabaseAdmin) que espera acesso total, exatamente como
--      a plataforma hospedada já fornece por padrão a todo projeto Supabase.
--   3. Fazer esse ajuste tabela por tabela, IN(SELECT/UPDATE/DELETE)
--      separadamente para cada uma das ~15 tabelas pré-existentes, replicaria
--      manualmente — com alto risco de divergência — exatamente o
--      comportamento que a plataforma hospedada já concede de forma
--      uniforme. Replicar esse baseline uniformemente é o que faz o
--      ambiente local se comportar como produção, em vez de inventar um
--      regime mais restrito que só existe localmente e mascara/expõe
--      falsos resultados de teste de RLS.
--
-- ALTER DEFAULT PRIVILEGES FOR ROLE postgres garante que isso sobrevive a
-- qualquer `supabase db reset` futuro (novas migrations continuam rodando
-- como `postgres`) sem precisar de comando manual dentro do container. O
-- GRANT direto abaixo cobre as tabelas que já existem no momento em que
-- esta migration roda (default privileges só valem para objetos criados
-- DEPOIS de serem definidos).
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO anon, authenticated, service_role;

-- SELECT, UPDATE e USAGE: réplica exata do padrão já usado pelo bootstrap
-- interno do próprio CLI para objetos de sequence de supabase_admin (`\ddp`
-- mostra defaclacl=rwU para esse dono) — sem USAGE, nextval()/currval() não
-- funcionam e um INSERT em coluna com DEFAULT nextval(...) falharia. Hoje
-- não há nenhuma sequence em public (todas as PKs usam gen_random_uuid()),
-- então isto é inofensivo agora; é preparação para não repetir a mesma
-- lacuna se uma sequence for introduzida no futuro.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT SELECT, UPDATE, USAGE ON SEQUENCES TO anon, authenticated, service_role;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO anon, authenticated, service_role;
GRANT SELECT, UPDATE, USAGE ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated, service_role;
