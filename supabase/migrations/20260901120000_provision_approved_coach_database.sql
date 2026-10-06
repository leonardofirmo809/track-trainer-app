-- Orquestração transacional de provisionamento de banco para treinadores
-- aprovados (candidatura self-service em coach_applications, ou reparo de
-- um coach que já existe mas ficou incompleto). Aditiva: não altera
-- nenhuma tabela, policy, trigger ou função existente.
--
-- Motivação: approve_coach_application (RPC) e create_coach_with_company
-- (RPC) eram chamadas separadamente pelo orquestrador TypeScript, o que
-- permitia o estado intermediário "role concedida + candidatura aprovada,
-- mas empresa nunca criada" caso a segunda chamada falhasse (bug real
-- observado em produção). Como as duas pertencem ao mesmo Postgres, esta
-- função executa TUDO que é responsabilidade do banco em uma única
-- transação implícita (uma função PL/pgSQL = uma transação): ou tudo
-- commita, ou nada é persistido.
--
-- Confirmação de e-mail via Supabase Admin Auth API (GoTrue) e escrita em
-- admin_audit_log NÃO fazem parte desta função — GoTrue não participa de
-- transação Postgres, e o audit log precisa registrar o resultado
-- combinado de banco+Auth. As duas ficam no orquestrador TypeScript
-- (src/lib/coach-provisioning.ts), chamadas depois desta RPC ter
-- commitado.
--
-- approve_coach_application permanece intacta e não é chamada por este
-- fluxo novo — ver COMMENT ao final deste arquivo.
--
-- Idempotência: reexecutar para o mesmo application_id/user_id, em
-- qualquer ponto de progresso anterior, nunca duplica role, empresa,
-- company_members ou histórico, e nunca sobrescreve plan/billing_cycle/
-- expires_at de uma empresa que já existe para o coach — mudar plano/
-- validade de um treinador já provisionado é responsabilidade de
-- update_company_plan/renew_company_access, não deste fluxo.
--
-- Concorrência: duas chamadas simultâneas para a MESMA application_id são
-- serializadas pelo FOR UPDATE na linha de coach_applications (a segunda
-- espera a primeira commitar e enxerga o estado já resolvido). Duas
-- chamadas simultâneas para o MESMO user_id sem compartilhar
-- application_id (ex.: aprovação + reparo manual disparados ao mesmo
-- tempo) são serializadas por um advisory lock transaction-scoped
-- adicional, chaveado por user_id.
CREATE OR REPLACE FUNCTION public.provision_approved_coach_database(
  _application_id UUID DEFAULT NULL,
  _user_id UUID DEFAULT NULL,
  _company_name TEXT DEFAULT NULL,
  _plan public.company_plan DEFAULT NULL,
  _billing_cycle public.company_billing_cycle DEFAULT NULL
)
RETURNS TABLE (
  user_id UUID,
  application_id UUID,
  company_id UUID,
  profile_created BOOLEAN,
  role_granted BOOLEAN,
  application_approved BOOLEAN,
  company_created BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _app RECORD;
  _has_app BOOLEAN := false;
  _resolved_user_id UUID;
  _resolved_application_id UUID;
  _profile_created BOOLEAN := false;
  _role_row_count INT;
  _role_granted BOOLEAN := false;
  _application_approved BOOLEAN := false;
  _company_id UUID;
  _company_created BOOLEAN := false;
  _membership RECORD;
  _membership_count INT;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Autenticação necessária.' USING ERRCODE = '28000';
  END IF;
  IF NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Apenas administradores globais podem provisionar treinadores.' USING ERRCODE = '42501';
  END IF;

  IF _application_id IS NULL AND _user_id IS NULL THEN
    RAISE EXCEPTION 'Informe application_id ou user_id.' USING ERRCODE = '22023';
  END IF;

  -- 1) Resolve (e trava, se houver candidatura) o alvo. FOR UPDATE aqui é
  -- o que serializa duas aprovações concorrentes da MESMA candidatura.
  IF _application_id IS NOT NULL THEN
    SELECT * INTO _app FROM public.coach_applications WHERE id = _application_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Solicitação não encontrada.' USING ERRCODE = '22023';
    END IF;
    IF _app.status = 'rejected' THEN
      RAISE EXCEPTION 'Esta solicitação foi recusada e não pode ser provisionada.' USING ERRCODE = '22023';
    END IF;
    _resolved_user_id := _app.user_id;
    _resolved_application_id := _app.id;
    _has_app := true;
    IF _user_id IS NOT NULL AND _user_id <> _resolved_user_id THEN
      RAISE EXCEPTION 'user_id informado não corresponde ao user_id da candidatura.' USING ERRCODE = '22023';
    END IF;
  ELSE
    _resolved_user_id := _user_id;
    SELECT * INTO _app FROM public.coach_applications WHERE coach_applications.user_id = _resolved_user_id FOR UPDATE;
    IF FOUND THEN
      _resolved_application_id := _app.id;
      _has_app := true;
      IF _app.status = 'rejected' THEN
        RAISE EXCEPTION 'A candidatura deste usuário foi recusada e não pode ser provisionada.' USING ERRCODE = '22023';
      END IF;
    END IF;
  END IF;

  -- 2) Trava adicional por usuário: cobre concorrência que não compartilha
  -- a mesma linha de coach_applications (ex.: reparo via user_id sem
  -- candidatura nenhuma). is_local=true — a trava é liberada automaticamente
  -- ao fim desta transação (commit ou rollback), nunca precisa de unlock
  -- manual.
  PERFORM pg_advisory_xact_lock(hashtext('coach_provisioning'), hashtext(_resolved_user_id::text));

  -- 3) Profile: só cria se ausente, e só a partir de uma fonte confiável —
  -- a própria coach_applications, preenchida pelo mesmo trigger
  -- handle_new_user() que teria criado o profile no cadastro. Nunca
  -- inventa full_name/phone. Se não há candidatura para servir de fonte,
  -- a ausência de profile é tratada como inconsistência estrutural que
  -- exige reparo manual explícito, não uma criação automática com dado
  -- incompleto.
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = _resolved_user_id) THEN
    IF NOT _has_app THEN
      RAISE EXCEPTION 'Perfil ausente para o usuário % e nenhuma candidatura encontrada para reconstrução — requer reparo administrativo manual.', _resolved_user_id
        USING ERRCODE = 'P0003';
    END IF;
    INSERT INTO public.profiles (id, full_name, phone)
    VALUES (_resolved_user_id, _app.full_name, _app.phone);
    _profile_created := true;
  END IF;

  -- 4) Role: ON CONFLICT DO NOTHING já é idempotente por natureza.
  INSERT INTO public.user_roles (user_id, role)
  VALUES (_resolved_user_id, 'coach')
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS _role_row_count = ROW_COUNT;
  _role_granted := _role_row_count > 0;

  -- 5) Candidatura: aprova só se ainda pendente. Reexecução sobre uma
  -- candidatura já aprovada não reescreve reviewed_by/reviewed_at (preserva
  -- quem/quando aprovou originalmente).
  IF _has_app AND _app.status = 'pending' THEN
    UPDATE public.coach_applications
      SET status = 'approved', reviewed_by = auth.uid(), reviewed_at = now()
      WHERE id = _resolved_application_id;
    _application_approved := true;
  END IF;

  -- 6) Empresa + membership: cria só se o usuário não tiver NENHUM vínculo
  -- em company_members. Reaproveita create_coach_with_company (já atômica,
  -- já grava plan/billing_cycle/expires_at + os dois históricos de plano/
  -- validade) em vez de duplicar essa lógica aqui — chamada SECURITY
  -- DEFINER dentro de outra SECURITY DEFINER, na mesma transação, mesmo
  -- padrão já seguro usado em outros pontos do projeto.
  SELECT count(*) INTO _membership_count
  FROM public.company_members cm
  WHERE cm.user_id = _resolved_user_id;

  IF _membership_count = 0 THEN
    IF _company_name IS NULL OR btrim(_company_name) = '' THEN
      RAISE EXCEPTION 'Nome da empresa é obrigatório para provisionar um treinador sem empresa.' USING ERRCODE = '22023';
    END IF;
    IF _plan IS NULL THEN
      RAISE EXCEPTION 'Selecione o plano da empresa do treinador.' USING ERRCODE = '22023';
    END IF;
    IF _billing_cycle IS NULL THEN
      RAISE EXCEPTION 'Selecione o ciclo de validade da empresa do treinador.' USING ERRCODE = '22023';
    END IF;

    SELECT c.company_id INTO _company_id
    FROM public.create_coach_with_company(_resolved_user_id, _company_name, _plan, _billing_cycle) AS c;
    _company_created := true;

  ELSIF _membership_count = 1 THEN
    -- Empresa já existente: validada estruturalmente, NUNCA recriada nem
    -- alterada. _company_name/_plan/_billing_cycle recebidos nesta chamada
    -- são ignorados de propósito — mudar plano/validade de um treinador já
    -- provisionado é responsabilidade de update_company_plan/
    -- renew_company_access, não deste fluxo.
    SELECT cm.company_id, cm.role, cm.can_manage_students, cm.can_manage_training
      INTO _membership
      FROM public.company_members cm
      WHERE cm.user_id = _resolved_user_id;

    IF NOT EXISTS (SELECT 1 FROM public.companies c WHERE c.id = _membership.company_id) THEN
      RAISE EXCEPTION 'company_members do treinador % aponta para uma empresa inexistente (%) — requer reparo administrativo.', _resolved_user_id, _membership.company_id
        USING ERRCODE = 'P0002';
    END IF;
    IF _membership.role <> 'owner' THEN
      RAISE EXCEPTION 'Treinador % já possui vínculo de empresa com papel "%", não "owner" — requer reparo administrativo, nenhuma alteração automática foi feita.', _resolved_user_id, _membership.role
        USING ERRCODE = 'P0002';
    END IF;
    IF NOT _membership.can_manage_students OR NOT _membership.can_manage_training THEN
      RAISE EXCEPTION 'Treinador % tem vínculo owner com permissões incompletas (can_manage_students=%, can_manage_training=%) — requer reparo administrativo.', _resolved_user_id, _membership.can_manage_students, _membership.can_manage_training
        USING ERRCODE = 'P0002';
    END IF;

    _company_id := _membership.company_id;

  ELSE
    -- Mais de um vínculo simultâneo não deveria ser possível (ver migration
    -- do índice único em company_members(user_id)), mas nunca escolhe um
    -- automaticamente nem cria outro — sempre reporta para reparo manual.
    RAISE EXCEPTION 'Treinador % possui % vínculos de empresa simultâneos — estado estrutural ambíguo, requer reparo administrativo.', _resolved_user_id, _membership_count
      USING ERRCODE = 'P0002';
  END IF;

  RETURN QUERY SELECT
    _resolved_user_id,
    _resolved_application_id,
    _company_id,
    _profile_created,
    _role_granted,
    _application_approved,
    _company_created;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.provision_approved_coach_database(UUID, UUID, TEXT, public.company_plan, public.company_billing_cycle) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.provision_approved_coach_database(UUID, UUID, TEXT, public.company_plan, public.company_billing_cycle) TO authenticated;

-- approve_coach_application deixa de ser chamada pelo fluxo de aprovação
-- (src/lib/admin-coaches.functions.ts passa a chamar
-- provision_approved_coach_database, que também garante empresa/plano/
-- validade na mesma transação). Não é removida nem alterada — permanece
-- funcional para qualquer uso manual futuro (ex.: SQL editor de suporte).
COMMENT ON FUNCTION public.approve_coach_application(uuid) IS
  'Legado: mantida por compatibilidade, mas não é mais chamada pelo fluxo de aprovação de treinadores (admin.treinadores.tsx), que usa provision_approved_coach_database desde 2026-09. Não remova sem antes confirmar que não há nenhum call site (grep por approve_coach_application em src/ e scripts/).';
