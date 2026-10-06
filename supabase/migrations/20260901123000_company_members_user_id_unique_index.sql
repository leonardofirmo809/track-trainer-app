-- Formaliza, como constraint de banco, a invariante que TODO caminho de
-- escrita em company_members já assume hoje: create_coach_with_company e
-- provision_approved_coach_database rejeitam se o usuário já tem vínculo;
-- transfer_coach_to_company e create_company_and_link_coach sempre fazem
-- DELETE do vínculo anterior antes de inserir o novo. Nunca existiu, no
-- desenho do produto, um coach com mais de um vínculo simultâneo em
-- company_members — esta migration só torna essa invariante uma garantia
-- do banco, fechando a janela de corrida que restava entre "checar" e
-- "inserir" em chamadas concorrentes.
--
-- Mesmo padrão de segurança de 20260804120000_add_company_plan.sql /
-- 20260810120000_add_company_validity.sql: valida ANTES de aplicar a
-- constraint, e ABORTA a migration inteira (nada é persistido, é a mesma
-- transação implícita do arquivo) se encontrar qualquer violação — nunca
-- apaga, mescla ou altera dados existentes para "resolver" a duplicata
-- sozinha. Se isto abortar, resolva manualmente (ver
-- scripts/check-company-members-duplicates.mjs para diagnosticar antes de
-- sequer tentar aplicar esta migration) e então reaplique.
DO $$
DECLARE
  _dupe_count INT;
  _dupes TEXT;
BEGIN
  SELECT count(*) INTO _dupe_count
  FROM (
    SELECT user_id FROM public.company_members GROUP BY user_id HAVING count(*) > 1
  ) d;

  IF _dupe_count > 0 THEN
    SELECT string_agg(user_id::text, ', ') INTO _dupes
    FROM (
      SELECT user_id FROM public.company_members GROUP BY user_id HAVING count(*) > 1
    ) d;
    RAISE EXCEPTION 'company_members_user_id_unique abortada: % usuário(s) com mais de um vínculo de empresa (user_id: %). Resolva manualmente (ver scripts/check-company-members-duplicates.mjs) antes de reaplicar esta migration.', _dupe_count, _dupes
      USING ERRCODE = 'P0001';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS company_members_user_id_unique ON public.company_members(user_id);
