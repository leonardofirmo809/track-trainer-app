-- Suporte ao diálogo "Gerenciar empresa" na aba Administração → Usuários:
-- permite ao admin global vincular/transferir/criar empresa para um
-- treinador já existente, e vincular/transferir/remover/criar empresa para
-- um corredor (via students.company_id, sem nunca criar company_members).
-- Aditiva: não altera nenhuma tabela, policy, trigger ou função existente.

-- 1. Treinador já existente recebe uma empresa NOVA (diferente de
-- create_coach_with_company, que é só para treinador recém-criado e REJEITA
-- se já houver empresa — aqui o caso é o oposto: o treinador pode já ter
-- empresa, que é removida como em transfer_coach_to_company, e o admin pode
-- escolher levar alunos junto). owner recebe can_manage_students=true e
-- can_manage_training=true, mesmo critério de create_coach_with_company.
CREATE OR REPLACE FUNCTION public.create_company_and_link_coach(
  _coach_user_id UUID,
  _company_name TEXT,
  _plan public.company_plan,
  _student_ids UUID[] DEFAULT '{}'::UUID[]
)
RETURNS TABLE (
  company_id UUID,
  company_name TEXT,
  company_slug TEXT,
  students_transferred INT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _new_company_id UUID;
  _slug TEXT;
  _transferred INT;
  _invalid_students INT;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Autenticação necessária.' USING ERRCODE = '28000';
  END IF;
  IF NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Apenas administradores globais podem executar esta ação.' USING ERRCODE = '42501';
  END IF;

  -- Mesmo critério de exclusão do backfill/transfer_coach_to_company: admin
  -- global nunca é tratado como treinador, mesmo com papel coach também.
  IF _coach_user_id IS NULL OR NOT public.has_role(_coach_user_id, 'coach') THEN
    RAISE EXCEPTION 'Usuário selecionado não é um treinador.' USING ERRCODE = '22023';
  END IF;
  IF public.has_role(_coach_user_id, 'admin') THEN
    RAISE EXCEPTION 'Administradores globais não podem ser vinculados como treinador.' USING ERRCODE = '42501';
  END IF;

  IF _company_name IS NULL OR btrim(_company_name) = '' THEN
    RAISE EXCEPTION 'Nome da empresa inválido.' USING ERRCODE = '22023';
  END IF;
  IF _plan IS NULL THEN
    RAISE EXCEPTION 'Selecione o plano da nova empresa.' USING ERRCODE = '22023';
  END IF;

  -- Todo student_id enviado precisa pertencer de fato a este treinador —
  -- nunca confia no client.
  IF cardinality(_student_ids) > 0 THEN
    SELECT count(*) INTO _invalid_students
    FROM unnest(_student_ids) AS sid
    WHERE NOT EXISTS (
      SELECT 1 FROM public.students s WHERE s.id = sid AND s.coach_id = _coach_user_id
    );
    IF _invalid_students > 0 THEN
      RAISE EXCEPTION 'Um ou mais alunos selecionados não pertencem a este treinador.' USING ERRCODE = '42501';
    END IF;
  END IF;

  _slug := public.generate_unique_company_slug(_company_name);

  PERFORM set_config('app.company_plan_write_authorized', 'true', true);

  INSERT INTO public.companies (name, slug, created_by, plan)
  VALUES (btrim(_company_name), _slug, _coach_user_id, _plan)
  RETURNING id INTO _new_company_id;

  INSERT INTO public.company_plan_history (company_id, previous_plan, new_plan, changed_by, reason, origin)
  VALUES (_new_company_id, NULL, _plan, auth.uid(), NULL, 'company_creation');

  PERFORM set_config('app.company_plan_write_authorized', 'false', true);

  -- Remove QUALQUER vínculo anterior (empresa antiga pode ficar sem owner —
  -- não é reposta automaticamente) e cria o vínculo owner na empresa nova.
  DELETE FROM public.company_members WHERE company_members.user_id = _coach_user_id;

  INSERT INTO public.company_members (company_id, user_id, role, can_manage_students, can_manage_training)
  VALUES (_new_company_id, _coach_user_id, 'owner', true, true);

  -- Só os alunos explicitamente escolhidos são movidos; coach_id nunca muda;
  -- training_plans/tests não têm company_id próprio, então não são tocados.
  _transferred := 0;
  IF cardinality(_student_ids) > 0 THEN
    UPDATE public.students
    SET company_id = _new_company_id, updated_at = now()
    WHERE id = ANY(_student_ids) AND coach_id = _coach_user_id;
    GET DIAGNOSTICS _transferred = ROW_COUNT;
  END IF;

  RETURN QUERY SELECT c.id, c.name, c.slug, _transferred FROM public.companies c WHERE c.id = _new_company_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.create_company_and_link_coach(UUID, TEXT, public.company_plan, UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_company_and_link_coach(UUID, TEXT, public.company_plan, UUID[]) TO authenticated;

-- 2. Vínculo empresarial de um corredor — exclusivamente via
-- students.company_id, NUNCA company_members (corredor não é membro de
-- empresa). _target_company_id = NULL remove o vínculo (corredor fica sem
-- empresa). Serve para vincular a uma empresa existente, transferir entre
-- empresas, e remover — as três ações do mesmo caminho atômico.
CREATE OR REPLACE FUNCTION public.assign_runner_company(
  _runner_user_id UUID,
  _target_company_id UUID DEFAULT NULL
)
RETURNS TABLE (student_id UUID, company_id UUID)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _target_status TEXT;
  _existing_student_id UUID;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Autenticação necessária.' USING ERRCODE = '28000';
  END IF;
  IF NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Apenas administradores globais podem executar esta ação.' USING ERRCODE = '42501';
  END IF;

  -- Só corredor "puro" (tem runner, não tem coach, não tem admin) — quem
  -- também é coach segue o fluxo de treinador, nunca este.
  IF _runner_user_id IS NULL OR NOT public.has_role(_runner_user_id, 'runner') THEN
    RAISE EXCEPTION 'Usuário selecionado não é um corredor.' USING ERRCODE = '22023';
  END IF;
  IF public.has_role(_runner_user_id, 'coach') OR public.has_role(_runner_user_id, 'admin') THEN
    RAISE EXCEPTION 'Este usuário deve ser gerenciado pelo fluxo de treinador, não pelo de corredor.' USING ERRCODE = '42501';
  END IF;

  IF _target_company_id IS NOT NULL THEN
    SELECT status INTO _target_status FROM public.companies WHERE id = _target_company_id FOR UPDATE;
    IF _target_status IS NULL THEN
      RAISE EXCEPTION 'Empresa de destino não encontrada.' USING ERRCODE = '22023';
    END IF;
    IF _target_status <> 'active' THEN
      RAISE EXCEPTION 'Empresa de destino não está ativa.' USING ERRCODE = '22023';
    END IF;
  END IF;

  SELECT s.id INTO _existing_student_id FROM public.students s WHERE s.user_id = _runner_user_id;
  IF _existing_student_id IS NULL THEN
    RAISE EXCEPTION 'Este corredor ainda não tem cadastro de aluno (onboarding não concluído).' USING ERRCODE = '22023';
  END IF;

  UPDATE public.students
  SET company_id = _target_company_id, updated_at = now()
  WHERE id = _existing_student_id;

  RETURN QUERY SELECT _existing_student_id, _target_company_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.assign_runner_company(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assign_runner_company(UUID, UUID) TO authenticated;

-- 3. Cria uma empresa nova e vincula o cadastro (students) do corredor a
-- ela. NUNCA cria company_members — corredor nunca vira owner nem membro.
CREATE OR REPLACE FUNCTION public.create_company_for_runner(
  _runner_user_id UUID,
  _company_name TEXT,
  _plan public.company_plan
)
RETURNS TABLE (
  company_id UUID,
  company_name TEXT,
  company_slug TEXT,
  student_id UUID
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _new_company_id UUID;
  _slug TEXT;
  _existing_student_id UUID;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Autenticação necessária.' USING ERRCODE = '28000';
  END IF;
  IF NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Apenas administradores globais podem executar esta ação.' USING ERRCODE = '42501';
  END IF;

  IF _runner_user_id IS NULL OR NOT public.has_role(_runner_user_id, 'runner') THEN
    RAISE EXCEPTION 'Usuário selecionado não é um corredor.' USING ERRCODE = '22023';
  END IF;
  IF public.has_role(_runner_user_id, 'coach') OR public.has_role(_runner_user_id, 'admin') THEN
    RAISE EXCEPTION 'Este usuário deve ser gerenciado pelo fluxo de treinador, não pelo de corredor.' USING ERRCODE = '42501';
  END IF;

  IF _company_name IS NULL OR btrim(_company_name) = '' THEN
    RAISE EXCEPTION 'Nome da empresa inválido.' USING ERRCODE = '22023';
  END IF;
  IF _plan IS NULL THEN
    RAISE EXCEPTION 'Selecione o plano da nova empresa.' USING ERRCODE = '22023';
  END IF;

  SELECT s.id INTO _existing_student_id FROM public.students s WHERE s.user_id = _runner_user_id;
  IF _existing_student_id IS NULL THEN
    RAISE EXCEPTION 'Este corredor ainda não tem cadastro de aluno (onboarding não concluído).' USING ERRCODE = '22023';
  END IF;

  _slug := public.generate_unique_company_slug(_company_name);

  PERFORM set_config('app.company_plan_write_authorized', 'true', true);

  INSERT INTO public.companies (name, slug, created_by, plan)
  VALUES (btrim(_company_name), _slug, _runner_user_id, _plan)
  RETURNING id INTO _new_company_id;

  INSERT INTO public.company_plan_history (company_id, previous_plan, new_plan, changed_by, reason, origin)
  VALUES (_new_company_id, NULL, _plan, auth.uid(), NULL, 'company_creation');

  PERFORM set_config('app.company_plan_write_authorized', 'false', true);

  UPDATE public.students
  SET company_id = _new_company_id, updated_at = now()
  WHERE id = _existing_student_id;

  RETURN QUERY SELECT c.id, c.name, c.slug, _existing_student_id FROM public.companies c WHERE c.id = _new_company_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.create_company_for_runner(UUID, TEXT, public.company_plan) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_company_for_runner(UUID, TEXT, public.company_plan) TO authenticated;
