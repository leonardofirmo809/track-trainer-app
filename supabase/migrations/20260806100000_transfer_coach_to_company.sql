-- Vínculo/transferência de treinadores entre empresas, pela tela Administração
-- → Empresas. Aditiva: não altera nenhuma tabela, policy, trigger ou função
-- existente.
--
-- Só o admin global pode mover um treinador (e, opcionalmente, alunos dele)
-- de uma empresa para outra em uma única operação atômica: remove o vínculo
-- anterior em company_members (a empresa antiga pode ficar sem nenhum
-- owner — isso é permitido), cria o vínculo na empresa de destino com o
-- papel escolhido, e atualiza students.company_id só dos alunos
-- explicitamente selecionados (coach_id nunca muda). training_plans/tests
-- não têm company_id próprio — a empresa deles é sempre derivada via
-- student_id → students.company_id — então não precisam de nenhum UPDATE
-- aqui; ver auditoria prévia que confirmou isso no schema.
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

  -- O alvo precisa ser, de fato, um treinador: tem app_role 'coach' e NUNCA
  -- 'admin' — mesmo critério de exclusão do backfill
  -- (backfill_coach_companies): um usuário com admin+coach continua sendo
  -- tratado como administrador global, nunca como treinador transferível,
  -- mesmo que também possua o papel coach. Isto também garante, como
  -- corolário, que um admin não consegue se "autotransferir" usando este
  -- caminho: para ser alvo válido ele não pode ter papel admin.
  IF _coach_user_id IS NULL OR NOT public.has_role(_coach_user_id, 'coach') THEN
    RAISE EXCEPTION 'Usuário selecionado não é um treinador.' USING ERRCODE = '22023';
  END IF;
  IF public.has_role(_coach_user_id, 'admin') THEN
    RAISE EXCEPTION 'Administradores globais não podem ser transferidos como treinador.' USING ERRCODE = '42501';
  END IF;

  IF _role IS NULL THEN
    RAISE EXCEPTION 'Selecione o papel do treinador na nova empresa.' USING ERRCODE = '22023';
  END IF;

  -- Empresa de destino precisa existir e estar ativa. Lock de linha evita
  -- corrida com uma desativação concorrente no meio desta transação.
  SELECT status INTO _target_status FROM public.companies WHERE id = _target_company_id FOR UPDATE;
  IF _target_status IS NULL THEN
    RAISE EXCEPTION 'Empresa de destino não encontrada.' USING ERRCODE = '22023';
  END IF;
  IF _target_status <> 'active' THEN
    RAISE EXCEPTION 'Empresa de destino não está ativa.' USING ERRCODE = '22023';
  END IF;

  -- Todo student_id enviado precisa pertencer de fato a este treinador —
  -- nunca confia em coach_id vindo do client; a checagem é contra o banco.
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

  -- Permissões coerentes com o papel (mesmo critério de create_coach_with_company
  -- para owner): owner/admin de empresa recebem can_manage_students=true;
  -- can_manage_training é sempre true, mesmo default usado em toda a base.
  _can_manage_students := (_role IN ('owner', 'admin'));

  -- Remove QUALQUER vínculo anterior deste usuário (não só na empresa de
  -- origem — cobre o caso raro de já haver mais de um vínculo) e recria do
  -- zero na empresa de destino. Isso também garante que nunca fica vínculo
  -- duplicado: mesmo que o treinador já fosse membro da empresa de destino,
  -- o DELETE+INSERT sempre termina em exatamente uma linha.
  -- `user_id` sozinho seria ambíguo aqui: RETURNS TABLE cria uma variável de
  -- saída chamada `user_id` visível em todo o corpo da função, colidindo com
  -- a coluna company_members.user_id — por isso a qualificação explícita.
  DELETE FROM public.company_members WHERE company_members.user_id = _coach_user_id;

  INSERT INTO public.company_members (company_id, user_id, role, can_manage_students, can_manage_training)
  VALUES (_target_company_id, _coach_user_id, _role, _can_manage_students, true);

  -- Transfere só os alunos explicitamente escolhidos. coach_id nunca muda —
  -- só company_id. Alunos não selecionados permanecem intactos na empresa
  -- anterior (nenhum UPDATE é feito neles). training_plans/tests desses
  -- alunos não são tocados: sua "empresa" é sempre derivada via student_id,
  -- nunca armazenada redundantemente.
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

REVOKE EXECUTE ON FUNCTION public.transfer_coach_to_company(UUID, UUID, public.company_role, UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.transfer_coach_to_company(UUID, UUID, public.company_role, UUID[]) TO authenticated;
