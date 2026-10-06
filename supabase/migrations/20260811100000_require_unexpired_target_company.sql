-- Empresa vencida não pode ser destino de vínculo/transferência de usuários,
-- mesmo com status='active'. Antes desta migration, transfer_coach_to_company
-- e assign_runner_company só checavam companies.status = 'active' — uma
-- empresa com status ativo mas expires_at no passado (vencida) passava sem
-- erro, permitindo vincular um treinador/corredor a uma empresa cujo acesso
-- já está bloqueado pelo gate central (company_access_active/
-- RESTRICTIVE policies) assim que a transferência terminasse.
--
-- Aditiva: mesma assinatura das duas funções (CREATE OR REPLACE, não DROP +
-- CREATE — nenhum parâmetro muda), nenhuma tabela/policy/trigger tocada.
-- renew_company_access NÃO é alterada por esta migration: administrador
-- global continua podendo renovar uma empresa vencida (senão nunca seria
-- possível tirá-la do estado vencido).

CREATE OR REPLACE FUNCTION public.transfer_coach_to_company(
  _coach_user_id UUID,
  _target_company_id UUID,
  _role public.company_role,
  _student_ids UUID[] DEFAULT '{}'::UUID[]
)
RETURNS TABLE (
  company_id UUID,
  user_id UUID,
  role public.company_role,
  students_transferred INT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _target_status TEXT;
  _target_expires_at TIMESTAMPTZ;
  _can_manage_students BOOLEAN;
  _transferred INT;
  _invalid_students INT;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Autenticação necessária.' USING ERRCODE = '28000';
  END IF;
  IF NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Apenas administradores globais podem transferir treinadores.' USING ERRCODE = '42501';
  END IF;

  IF _coach_user_id IS NULL OR NOT public.has_role(_coach_user_id, 'coach') THEN
    RAISE EXCEPTION 'Usuário selecionado não é um treinador.' USING ERRCODE = '22023';
  END IF;
  IF public.has_role(_coach_user_id, 'admin') THEN
    RAISE EXCEPTION 'Administradores globais não podem ser transferidos como treinador.' USING ERRCODE = '42501';
  END IF;

  IF _role IS NULL THEN
    RAISE EXCEPTION 'Selecione o papel do treinador na nova empresa.' USING ERRCODE = '22023';
  END IF;

  -- Empresa de destino precisa existir, estar ativa E não estar vencida.
  -- Lock de linha evita corrida com uma desativação/vencimento concorrente
  -- no meio desta transação.
  SELECT status, expires_at INTO _target_status, _target_expires_at
  FROM public.companies WHERE id = _target_company_id FOR UPDATE;
  IF _target_status IS NULL THEN
    RAISE EXCEPTION 'Empresa de destino não encontrada.' USING ERRCODE = '22023';
  END IF;
  IF _target_status <> 'active' THEN
    RAISE EXCEPTION 'Empresa de destino não está ativa.' USING ERRCODE = '22023';
  END IF;
  IF _target_expires_at <= now() THEN
    RAISE EXCEPTION 'Empresa de destino está com o acesso vencido.' USING ERRCODE = '22023';
  END IF;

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

  _can_manage_students := (_role IN ('owner', 'admin'));

  DELETE FROM public.company_members WHERE company_members.user_id = _coach_user_id;

  INSERT INTO public.company_members (company_id, user_id, role, can_manage_students, can_manage_training)
  VALUES (_target_company_id, _coach_user_id, _role, _can_manage_students, true);

  _transferred := 0;
  IF cardinality(_student_ids) > 0 THEN
    UPDATE public.students
    SET company_id = _target_company_id, updated_at = now()
    WHERE id = ANY(_student_ids) AND coach_id = _coach_user_id;
    GET DIAGNOSTICS _transferred = ROW_COUNT;
  END IF;

  RETURN QUERY SELECT _target_company_id, _coach_user_id, _role, _transferred;
END;
$$;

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
  _target_expires_at TIMESTAMPTZ;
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

  IF _target_company_id IS NOT NULL THEN
    SELECT status, expires_at INTO _target_status, _target_expires_at
    FROM public.companies WHERE id = _target_company_id FOR UPDATE;
    IF _target_status IS NULL THEN
      RAISE EXCEPTION 'Empresa de destino não encontrada.' USING ERRCODE = '22023';
    END IF;
    IF _target_status <> 'active' THEN
      RAISE EXCEPTION 'Empresa de destino não está ativa.' USING ERRCODE = '22023';
    END IF;
    IF _target_expires_at <= now() THEN
      RAISE EXCEPTION 'Empresa de destino está com o acesso vencido.' USING ERRCODE = '22023';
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
