-- Diagnóstico somente-leitura de provisionamento de treinadores.
-- Aditiva: não altera nenhuma tabela, policy, trigger ou função existente.
--
-- Deliberadamente NÃO consulta auth.users (nem email_confirmed_at, nem
-- qualquer outra coluna). Confirmação de e-mail é responsabilidade
-- exclusiva do orquestrador TypeScript (via supabaseAdmin.auth.admin.
-- getUserById, service role, nunca exposto ao client) — dar a uma função
-- SECURITY DEFINER em public acesso de leitura a auth.users ampliaria a
-- superfície de exposição de dados de Auth sem necessidade real: o mesmo
-- resultado (achados combinados de banco+e-mail) é obtido compondo esta
-- função com a checagem de e-mail no TS, sem nunca dar a nenhuma função
-- SQL callable por `authenticated` a capacidade de ler dados de Auth de
-- outro usuário.
--
-- check_coach_provisioning_db(_user_id): achados estruturais de UM
-- treinador. audit_coach_provisioning_db(): mesma checagem, em lote, para
-- todo usuário com role coach ou com candidatura em coach_applications.
--
-- Não inclui "empresa vencida" como achado — validade comercial
-- (expires_at/status) é um conceito separado de integridade estrutural do
-- cadastro, resolvido por public.company_access_active (já existente,
-- reaproveitada, não duplicada aqui). Um coach corretamente provisionado
-- com empresa vencida não é reportado por nenhuma destas duas funções.
CREATE OR REPLACE FUNCTION public.check_coach_provisioning_db(_user_id UUID)
RETURNS TABLE (finding_code TEXT, detail JSONB)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _has_coach_role BOOLEAN;
  _has_profile BOOLEAN;
  _app RECORD;
  _has_app BOOLEAN;
  _membership_count INT;
  _membership RECORD;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Autenticação necessária.' USING ERRCODE = '28000';
  END IF;
  IF NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Apenas administradores globais podem executar este diagnóstico.' USING ERRCODE = '42501';
  END IF;
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'user_id é obrigatório.' USING ERRCODE = '22023';
  END IF;

  SELECT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id = _user_id) INTO _has_profile;
  IF NOT _has_profile THEN
    finding_code := 'profile_missing';
    detail := '{}'::jsonb;
    RETURN NEXT;
  END IF;

  _has_coach_role := public.has_role(_user_id, 'coach');
  IF NOT _has_coach_role THEN
    finding_code := 'coach_role_missing';
    detail := '{}'::jsonb;
    RETURN NEXT;
  END IF;

  SELECT * INTO _app FROM public.coach_applications ca WHERE ca.user_id = _user_id;
  _has_app := FOUND;
  IF _has_app AND _app.status <> 'approved' THEN
    finding_code := 'application_not_approved';
    detail := jsonb_build_object('application_id', _app.id, 'status', _app.status);
    RETURN NEXT;
  END IF;

  -- Achados de empresa só fazem sentido para quem de fato tem role coach —
  -- alguém sem a role ainda não deveria ter empresa/membership.
  IF _has_coach_role THEN
    SELECT count(*) INTO _membership_count FROM public.company_members cm WHERE cm.user_id = _user_id;

    IF _membership_count = 0 THEN
      finding_code := 'company_missing';
      detail := '{}'::jsonb;
      RETURN NEXT;
    ELSIF _membership_count > 1 THEN
      finding_code := 'duplicate_membership';
      detail := jsonb_build_object('count', _membership_count);
      RETURN NEXT;
    ELSE
      SELECT cm.company_id, cm.role, cm.can_manage_students, cm.can_manage_training
        INTO _membership
        FROM public.company_members cm
        WHERE cm.user_id = _user_id;

      IF NOT EXISTS (SELECT 1 FROM public.companies c WHERE c.id = _membership.company_id) THEN
        finding_code := 'company_not_found';
        detail := jsonb_build_object('company_id', _membership.company_id);
        RETURN NEXT;
      END IF;

      IF _membership.role <> 'owner' THEN
        finding_code := 'membership_role_not_owner';
        detail := jsonb_build_object('company_id', _membership.company_id, 'role', _membership.role);
        RETURN NEXT;
      END IF;

      IF NOT _membership.can_manage_students OR NOT _membership.can_manage_training THEN
        finding_code := 'membership_permissions_incomplete';
        detail := jsonb_build_object(
          'company_id', _membership.company_id,
          'can_manage_students', _membership.can_manage_students,
          'can_manage_training', _membership.can_manage_training
        );
        RETURN NEXT;
      END IF;
    END IF;
  END IF;

  RETURN;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.check_coach_provisioning_db(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_coach_provisioning_db(UUID) TO authenticated;

-- Versão em lote: todo user_id com role 'coach' OU com candidatura em
-- coach_applications (cobre também quem se candidatou mas nunca chegou a
-- ter a role concedida). Puramente leitura — nenhuma escrita, nenhuma
-- correção automática.
CREATE OR REPLACE FUNCTION public.audit_coach_provisioning_db()
RETURNS TABLE (user_id UUID, finding_code TEXT, detail JSONB)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r RECORD;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Autenticação necessária.' USING ERRCODE = '28000';
  END IF;
  IF NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Apenas administradores globais podem executar esta auditoria.' USING ERRCODE = '42501';
  END IF;

  FOR r IN
    SELECT DISTINCT u.uid FROM (
      SELECT ur.user_id AS uid FROM public.user_roles ur WHERE ur.role = 'coach'
      UNION
      SELECT ca.user_id AS uid FROM public.coach_applications ca
    ) u
  LOOP
    RETURN QUERY SELECT r.uid, f.finding_code, f.detail FROM public.check_coach_provisioning_db(r.uid) f;
  END LOOP;

  RETURN;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.audit_coach_provisioning_db() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.audit_coach_provisioning_db() TO authenticated;
