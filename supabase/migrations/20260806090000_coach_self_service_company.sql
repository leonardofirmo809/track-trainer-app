-- Garante que todo treinador tenha uma empresa própria associada.
-- Aditiva: não altera nenhuma tabela, policy, trigger ou função existente.
--
-- Esta migration cria apenas as funções (nenhuma delas é chamada aqui). O
-- backfill em si (chamar backfill_coach_companies()) fica na migration
-- seguinte, em transação separada — necessário porque este arquivo também
-- adiciona um novo valor ao enum company_plan_change_origin, e o Postgres não
-- permite usar um valor de enum recém-adicionado na MESMA transação em que
-- foi adicionado (a função pode ser CRIADA aqui sem problema — só não pode
-- ser CHAMADA aqui).

-- 1. Nova origem de histórico de plano, específica para o backfill.
ALTER TYPE public.company_plan_change_origin ADD VALUE IF NOT EXISTS 'coach_company_backfill';

-- 2. Geração de slug único a partir de um nome. Não existia nenhuma lógica de
-- geração de slug no projeto até aqui (era sempre digitado manualmente ou
-- deixado NULL) — precisa existir agora porque a criação automática de
-- empresa (backfill e novo treinador) nunca tem um slug informado pelo
-- usuário. SECURITY DEFINER para enxergar todas as empresas ao checar
-- colisão (não só as do chamador), evitando depender do UNIQUE constraint
-- para pegar colisões que a RLS esconderia.
CREATE OR REPLACE FUNCTION public.generate_unique_company_slug(_name TEXT)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _base TEXT;
  _candidate TEXT;
  _n INT := 1;
BEGIN
  _base := lower(btrim(_name));
  _base := regexp_replace(_base, '[^a-z0-9]+', '-', 'g');
  _base := regexp_replace(_base, '-{2,}', '-', 'g');
  _base := btrim(_base, '-');
  IF _base = '' THEN
    _base := 'empresa';
  END IF;
  _base := left(_base, 60);

  _candidate := _base;
  WHILE EXISTS (SELECT 1 FROM public.companies WHERE slug = _candidate) LOOP
    _n := _n + 1;
    _candidate := _base || '-' || _n;
  END LOOP;

  RETURN _candidate;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.generate_unique_company_slug(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.generate_unique_company_slug(TEXT) TO authenticated;

-- 3. Helper de RLS: é o dono (owner) da empresa? Mesmo raciocínio de
-- is_company_member (SECURITY DEFINER evita recursão de RLS dentro de
-- policies), mas também exige role = 'owner' e empresa ativa.
CREATE OR REPLACE FUNCTION public.is_company_owner(_user_id UUID, _company_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.company_members cm
    JOIN public.companies co ON co.id = cm.company_id
    WHERE cm.user_id = _user_id
      AND cm.company_id = _company_id
      AND cm.role = 'owner'
      AND co.status = 'active'
  )
$$;

REVOKE EXECUTE ON FUNCTION public.is_company_owner(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_company_owner(UUID, UUID) TO authenticated;

-- 4. Criação atômica de empresa + vínculo owner para um treinador recém
-- criado pelo admin global. Mesmo padrão de create_company_with_plan: só
-- pode ser chamada pela sessão de um admin global autenticado
-- (has_role(auth.uid(), 'admin')), nunca aceita _plan implícito. Não mexe em
-- profiles/user_roles — isso já é responsabilidade do trigger
-- handle_new_user()/do server function que cria o usuário via Admin Auth,
-- antes de chamar esta RPC.
CREATE OR REPLACE FUNCTION public.create_coach_with_company(
  _user_id UUID,
  _company_name TEXT,
  _plan public.company_plan
)
RETURNS TABLE (company_id UUID, company_name TEXT, company_slug TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _company_id UUID;
  _slug TEXT;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Autenticação necessária.' USING ERRCODE = '28000';
  END IF;
  IF NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Apenas administradores globais podem criar treinadores.' USING ERRCODE = '42501';
  END IF;
  IF _company_name IS NULL OR btrim(_company_name) = '' THEN
    RAISE EXCEPTION 'Nome do treinador inválido.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.company_members WHERE user_id = _user_id) THEN
    RAISE EXCEPTION 'Este usuário já possui empresa.' USING ERRCODE = '23505';
  END IF;

  _slug := public.generate_unique_company_slug(_company_name);

  PERFORM set_config('app.company_plan_write_authorized', 'true', true);

  INSERT INTO public.companies (name, slug, created_by, plan)
  VALUES (btrim(_company_name), _slug, _user_id, _plan)
  RETURNING id INTO _company_id;

  INSERT INTO public.company_plan_history (company_id, previous_plan, new_plan, changed_by, reason, origin)
  VALUES (_company_id, NULL, _plan, auth.uid(), NULL, 'company_creation');

  PERFORM set_config('app.company_plan_write_authorized', 'false', true);

  INSERT INTO public.company_members (company_id, user_id, role, can_manage_students, can_manage_training)
  VALUES (_company_id, _user_id, 'owner', true, true);

  RETURN QUERY SELECT c.id, c.name, c.slug FROM public.companies c WHERE c.id = _company_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.create_coach_with_company(UUID, TEXT, public.company_plan) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_coach_with_company(UUID, TEXT, public.company_plan) TO authenticated;

-- 5. Owner altera SOMENTE o nome da própria empresa. Não existe (e não deve
-- existir) nenhuma policy de UPDATE em companies para não-admin — esta RPC é
-- a única via de escrita para um owner, e toca exclusivamente a coluna
-- `name`: plan/status/created_by/slug ficam de fora por construção (nem
-- aparecem no UPDATE), não por uma checagem que poderia ser esquecida depois.
CREATE OR REPLACE FUNCTION public.update_own_company_name(
  _company_id UUID,
  _new_name TEXT
)
RETURNS TABLE (id UUID, name TEXT, slug TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Autenticação necessária.' USING ERRCODE = '28000';
  END IF;
  IF _new_name IS NULL OR btrim(_new_name) = '' THEN
    RAISE EXCEPTION 'Nome da empresa não pode ser vazio.' USING ERRCODE = '22023';
  END IF;
  IF length(btrim(_new_name)) > 120 THEN
    RAISE EXCEPTION 'Nome da empresa deve ter no máximo 120 caracteres.' USING ERRCODE = '22023';
  END IF;
  IF NOT public.is_company_owner(auth.uid(), _company_id) THEN
    RAISE EXCEPTION 'Apenas o responsável (owner) da empresa pode alterar o nome.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.companies SET name = btrim(_new_name) WHERE companies.id = _company_id;

  RETURN QUERY SELECT c.id, c.name, c.slug FROM public.companies c WHERE c.id = _company_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.update_own_company_name(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_own_company_name(UUID, TEXT) TO authenticated;

-- 6. Backfill idempotente: toda conta com app_role = 'coach', que não é
-- admin global (mesmo que TAMBÉM tenha app_role = 'admin' — a exclusão é por
-- ausência total de qualquer vínculo admin, não por qual papel "prevalece")
-- e ainda não tem nenhum vínculo em company_members, recebe uma empresa
-- própria em Plano Completo, com o treinador como owner
-- (can_manage_students = can_manage_training = true). Reexecutar não duplica
-- nada: a condição "NOT EXISTS company_members" naturalmente exclui quem já
-- foi processado (ou já tinha empresa por outro motivo).
--
-- Cada treinador ainda é tentado em seu próprio bloco BEGIN/EXCEPTION (um
-- savepoint implícito), então um erro técnico isolado não impede que os
-- demais treinadores do mesmo laço sejam tentados. Mas isso NUNCA pode virar
-- sucesso silencioso: ao final do laço, uma validação re-executa a MESMA
-- condição de elegibilidade, agora restrita a quem tem nome válido — se
-- sobrar qualquer linha (ou se algum erro técnico foi capturado no laço), a
-- função inteira falha com RAISE EXCEPTION. Como esta função não usa COMMIT
-- interno, uma falha aqui desfaz TODAS as empresas criadas nesta mesma
-- chamada (não só a do treinador que falhou) — não existe "sucesso
-- parcial": ou o lote inteiro de elegíveis-com-nome-válido é concluído, ou
-- nada é persistido e quem chamou recebe um erro claro para investigar e
-- executar de novo (reexecução permanece idempotente, pois nada ficou
-- persistido da tentativa que falhou). Sem nome válido em
-- profiles.full_name: nada é criado para esse treinador — ele é
-- deliberadamente ignorado (não é uma falha) e reportado na linha
-- 'skipped_no_name' do resultado, nunca inventa nome.
CREATE OR REPLACE FUNCTION public.backfill_coach_companies()
RETURNS TABLE (user_id UUID, company_id UUID, action TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r RECORD;
  _company_id UUID;
  _slug TEXT;
  _failures TEXT[] := ARRAY[]::TEXT[];
  _still_pending INT;
BEGIN
  -- auth.uid() IS NULL cobre a execução em contexto de migration (sem
  -- sessão). Quando chamada por uma sessão autenticada (ex.: reexecução
  -- administrativa futura via RPC), exige admin global, mesmo padrão das
  -- demais RPCs de empresa.
  IF auth.uid() IS NOT NULL AND NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Apenas administradores globais podem executar o backfill.' USING ERRCODE = '42501';
  END IF;

  FOR r IN
    SELECT ur.user_id, p.full_name
    FROM public.user_roles ur
    JOIN public.profiles p ON p.id = ur.user_id
    WHERE ur.role = 'coach'
      AND NOT EXISTS (
        SELECT 1 FROM public.user_roles a WHERE a.user_id = ur.user_id AND a.role = 'admin'
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.company_members cm WHERE cm.user_id = ur.user_id
      )
  LOOP
    BEGIN
      IF r.full_name IS NULL OR btrim(r.full_name) = '' THEN
        user_id := r.user_id;
        company_id := NULL;
        action := 'skipped_no_name';
        RETURN NEXT;
        CONTINUE;
      END IF;

      _slug := public.generate_unique_company_slug(r.full_name);

      PERFORM set_config('app.company_plan_write_authorized', 'true', true);

      INSERT INTO public.companies (name, slug, created_by, plan)
      VALUES (btrim(r.full_name), _slug, r.user_id, 'completo')
      RETURNING id INTO _company_id;

      INSERT INTO public.company_plan_history (company_id, previous_plan, new_plan, changed_by, reason, origin)
      VALUES (
        _company_id, NULL, 'completo', NULL,
        'Backfill automático: treinador sem empresa própria.',
        'coach_company_backfill'
      );

      PERFORM set_config('app.company_plan_write_authorized', 'false', true);

      INSERT INTO public.company_members (company_id, user_id, role, can_manage_students, can_manage_training)
      VALUES (_company_id, r.user_id, 'owner', true, true);

      user_id := r.user_id;
      company_id := _company_id;
      action := 'created';
      RETURN NEXT;
    EXCEPTION WHEN OTHERS THEN
      -- Não retorna a linha como sucesso nem silencia o problema: apenas
      -- acumula para a validação final abaixo decidir se todo o lote falha.
      _failures := _failures || (r.user_id::text || ': ' || SQLERRM);
    END;
  END LOOP;

  -- Validação final: nenhum coach elegível com nome válido pode continuar
  -- sem empresa ao final desta chamada. Reaplica a MESMA condição de
  -- elegibilidade do laço acima (não uma aproximação), restrita a nome
  -- válido — cobre tanto as falhas técnicas já capturadas quanto qualquer
  -- estado inesperado que não tenha passado pelo laço.
  SELECT count(*) INTO _still_pending
  FROM public.user_roles ur
  JOIN public.profiles p ON p.id = ur.user_id
  WHERE ur.role = 'coach'
    AND p.full_name IS NOT NULL AND btrim(p.full_name) <> ''
    AND NOT EXISTS (
      SELECT 1 FROM public.user_roles a WHERE a.user_id = ur.user_id AND a.role = 'admin'
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.company_members cm WHERE cm.user_id = ur.user_id
    );

  IF _still_pending > 0 OR array_length(_failures, 1) > 0 THEN
    RAISE EXCEPTION 'backfill_coach_companies incompleto: % treinador(es) elegível(is) com nome válido continuam sem empresa. Falhas técnicas capturadas: %',
      _still_pending,
      COALESCE(array_to_string(_failures, ' | '), '(nenhuma capturada — validação final encontrou pendência inesperada)')
      USING ERRCODE = 'P0001';
  END IF;

  RETURN;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.backfill_coach_companies() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.backfill_coach_companies() TO authenticated;
