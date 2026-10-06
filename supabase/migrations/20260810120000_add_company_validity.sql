-- Validade de plano das empresas (billing_cycle + expires_at).
-- Aditiva: não remove nenhuma coluna, tabela, policy, trigger ou função
-- existente. Segue exatamente o mesmo padrão já usado para `plan` em
-- 20260804120000_add_company_plan.sql: coluna nullable -> backfill ->
-- validação explícita -> NOT NULL sem DEFAULT, trigger guard com GUC
-- transaction-local, histórico append-only com RLS somente-leitura para
-- admin global.
--
-- Sequência do arquivo:
--   1) enums (company_billing_cycle, company_validity_change_origin)
--   2) helper puro company_billing_cycle_interval()
--   3) colunas companies.billing_cycle / companies.expires_at + backfill +
--      NOT NULL
--   4) tabela company_validity_history + RLS + triggers de guarda
--   5) backfill do histórico para empresas existentes
--   6) funções de gate: company_access_active, student_company_access_active,
--      get_my_access_status
--   7) policies RESTRICTIVE em students/tests/training_plans
--   8) RPCs de criação de empresa atualizadas (DROP + CREATE: mudam de
--      assinatura, exigindo _billing_cycle) e nova RPC renew_company_access
--   9) backfill_coach_companies() atualizada para gravar billing_cycle/
--      expires_at (hardcoded 'annual', mesmo critério já usado para
--      plan='completo' nesta função)

-- ═══════════════════════════════════════════════════════════════════════════
-- 1. Enums
-- ═══════════════════════════════════════════════════════════════════════════

DO $$ BEGIN
  CREATE TYPE public.company_billing_cycle AS ENUM ('monthly', 'quarterly', 'semiannual', 'annual');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Origem de uma entrada no histórico de validade. Extensível no futuro via
-- ALTER TYPE ... ADD VALUE, mesmo padrão de company_plan_change_origin.
DO $$ BEGIN
  CREATE TYPE public.company_validity_change_origin AS ENUM (
    'company_creation',
    'manual_renewal',
    'existing_company_backfill'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 2. Helper puro: ciclo -> intervalo. Única fonte de verdade para "quanto
-- tempo cada ciclo vale" — usado tanto na criação de empresa quanto na
-- renovação, para nunca duplicar o mapeamento mensal/trimestral/semestral/
-- anual em mais de um lugar no banco.
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.company_billing_cycle_interval(_cycle public.company_billing_cycle)
RETURNS INTERVAL
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE _cycle
    WHEN 'monthly'    THEN INTERVAL '1 month'
    WHEN 'quarterly'  THEN INTERVAL '3 months'
    WHEN 'semiannual' THEN INTERVAL '6 months'
    WHEN 'annual'     THEN INTERVAL '12 months'
  END;
$$;

REVOKE EXECUTE ON FUNCTION public.company_billing_cycle_interval(public.company_billing_cycle) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.company_billing_cycle_interval(public.company_billing_cycle) TO authenticated;

-- ═══════════════════════════════════════════════════════════════════════════
-- 3. companies.billing_cycle / companies.expires_at
-- ═══════════════════════════════════════════════════════════════════════════

ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS billing_cycle public.company_billing_cycle;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

-- Backfill: toda empresa que já existir até este momento recebe ciclo anual
-- vencendo 12 meses após a própria criação — regra de negócio explícita do
-- backfill (não é um "valor padrão" para empresas novas, que continuam sem
-- nenhum default silencioso; ver passo 8 abaixo).
UPDATE public.companies
SET billing_cycle = 'annual', expires_at = created_at + INTERVAL '12 months'
WHERE expires_at IS NULL;

DO $$
DECLARE _missing INT;
BEGIN
  SELECT count(*) INTO _missing FROM public.companies WHERE billing_cycle IS NULL OR expires_at IS NULL;
  IF _missing > 0 THEN
    RAISE EXCEPTION 'company validity backfill incompleto: % empresa(s) sem billing_cycle/expires_at', _missing;
  END IF;
END $$;

ALTER TABLE public.companies ALTER COLUMN billing_cycle SET NOT NULL;
ALTER TABLE public.companies ALTER COLUMN expires_at SET NOT NULL;

-- ═══════════════════════════════════════════════════════════════════════════
-- 4. company_validity_history — histórico específico de validade (separado
-- de company_plan_history: campos diferentes, motivo de mudança diferente —
-- não conflita nem substitui o histórico de troca de plano já existente).
-- ═══════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.company_validity_history (
  id                   UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id           UUID        NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  previous_expires_at  TIMESTAMPTZ,
  new_expires_at       TIMESTAMPTZ NOT NULL,
  billing_cycle        public.company_billing_cycle NOT NULL,
  changed_by           UUID        REFERENCES auth.users(id) ON DELETE SET NULL,
  reason               TEXT,
  origin               public.company_validity_change_origin NOT NULL,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS company_validity_history_company_id_idx
  ON public.company_validity_history(company_id, created_at DESC);

ALTER TABLE public.company_validity_history ENABLE ROW LEVEL SECURITY;

CREATE POLICY "global admins read company validity history"
  ON public.company_validity_history FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

-- Trava de auditoria, mesmo mecanismo de companies_plan_write_guard: só as
-- RPCs abaixo (que abrem a janela app.company_validity_write_authorized)
-- podem tocar billing_cycle/expires_at ou gravar histórico de validade —
-- nem um admin global via PostgREST direto, nem o service role fora das
-- RPCs.
CREATE OR REPLACE FUNCTION public.protect_company_validity_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE _touched BOOLEAN;
BEGIN
  IF TG_OP = 'INSERT' THEN
    _touched := true;
  ELSE
    _touched := (NEW.billing_cycle IS DISTINCT FROM OLD.billing_cycle)
             OR (NEW.expires_at IS DISTINCT FROM OLD.expires_at);
  END IF;

  IF _touched AND current_setting('app.company_validity_write_authorized', true) IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'companies.billing_cycle/expires_at só podem ser definidos/alterados pelas RPCs de criação de empresa ou por renew_company_access.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS companies_validity_write_guard ON public.companies;
CREATE TRIGGER companies_validity_write_guard
  BEFORE INSERT OR UPDATE ON public.companies
  FOR EACH ROW EXECUTE FUNCTION public.protect_company_validity_columns();

CREATE OR REPLACE FUNCTION public.protect_company_validity_history_writes()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_setting('app.company_validity_write_authorized', true) IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'company_validity_history só pode ser escrita pelas RPCs de criação de empresa ou por renew_company_access.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS company_validity_history_write_guard ON public.company_validity_history;
CREATE TRIGGER company_validity_history_write_guard
  BEFORE INSERT OR UPDATE ON public.company_validity_history
  FOR EACH ROW EXECUTE FUNCTION public.protect_company_validity_history_writes();

-- Backfill do histórico: uma linha por empresa existente, refletindo o
-- backfill de billing_cycle/expires_at feito acima. changed_by = NULL
-- (nenhum admin específico decidiu isso — foi uma migration).
DO $$
BEGIN
  PERFORM set_config('app.company_validity_write_authorized', 'true', true);

  INSERT INTO public.company_validity_history (company_id, previous_expires_at, new_expires_at, billing_cycle, changed_by, reason, origin)
  SELECT c.id, NULL, c.expires_at, c.billing_cycle, NULL,
         'Backfill: empresa existente antes da funcionalidade de validade de planos.',
         'existing_company_backfill'
  FROM public.companies c
  WHERE NOT EXISTS (SELECT 1 FROM public.company_validity_history h WHERE h.company_id = c.id);

  PERFORM set_config('app.company_validity_write_authorized', 'false', true);
END $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 6. Funções de gate central de acesso.
-- ═══════════════════════════════════════════════════════════════════════════

-- company_access_active: única fonte de verdade em SQL para "esta empresa
-- está ativa e não vencida". SECURITY DEFINER pelo mesmo motivo de
-- company_plan_allows_new_training_plan: é avaliada dentro de policies RLS
-- no contexto de `authenticated`, inclusive para corredores que não são
-- company_members e portanto não teriam SELECT direto em companies.
CREATE OR REPLACE FUNCTION public.company_access_active(_company_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.companies c
    WHERE c.id = _company_id AND c.status = 'active' AND c.expires_at > now()
  )
$$;

REVOKE EXECUTE ON FUNCTION public.company_access_active(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.company_access_active(UUID) TO authenticated;

-- student_company_access_active: mesma regra, resolvida a partir de um
-- student_id (usado pelas policies de tests/training_plans, que não têm
-- company_id próprio). Aluno sem empresa (company_id IS NULL) ou aluno
-- inexistente => true (não bloqueia por um motivo que não é "empresa
-- vencida").
CREATE OR REPLACE FUNCTION public.student_company_access_active(_student_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(
    (SELECT s.company_id IS NULL OR public.company_access_active(s.company_id)
     FROM public.students s WHERE s.id = _student_id),
    true
  )
$$;

REVOKE EXECUTE ON FUNCTION public.student_company_access_active(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.student_company_access_active(UUID) TO authenticated;

-- get_my_access_status: regra central para o gate de rota do frontend.
-- Resolve a empresa efetiva do usuário chamador (admin global nunca é
-- bloqueado; coach — inclusive coach+runner — via company_members; corredor
-- puro via students.user_id) e devolve se o acesso está bloqueado. Nunca
-- aceita company_id do cliente — tudo resolvido a partir de auth.uid().
CREATE OR REPLACE FUNCTION public.get_my_access_status()
RETURNS TABLE (is_blocked BOOLEAN, is_global_admin BOOLEAN, company_id UUID)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _uid UUID := auth.uid();
  _is_admin BOOLEAN;
  _company_id UUID;
BEGIN
  IF _uid IS NULL THEN
    RETURN QUERY SELECT true, false, NULL::UUID;
    RETURN;
  END IF;

  _is_admin := public.has_role(_uid, 'admin');
  IF _is_admin THEN
    RETURN QUERY SELECT false, true, NULL::UUID;
    RETURN;
  END IF;

  -- Coach (inclusive coach+runner): vínculo empresarial via company_members.
  SELECT cm.company_id INTO _company_id
  FROM public.company_members cm
  WHERE cm.user_id = _uid
  LIMIT 1;

  -- Corredor puro: vínculo via students.user_id.
  IF _company_id IS NULL THEN
    SELECT s.company_id INTO _company_id
    FROM public.students s
    WHERE s.user_id = _uid
    LIMIT 1;
  END IF;

  IF _company_id IS NULL THEN
    RETURN QUERY SELECT false, false, NULL::UUID;
    RETURN;
  END IF;

  RETURN QUERY SELECT NOT public.company_access_active(_company_id), false, _company_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_my_access_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_access_status() TO authenticated;

-- ═══════════════════════════════════════════════════════════════════════════
-- 7. Policies RESTRICTIVE — gate central aplicado nas 3 tabelas de dados
-- operacionais (students/tests/training_plans). Uma policy RESTRICTIVE é
-- combinada com AND sobre TODAS as policies permissivas do mesmo comando —
-- adiciona uma exigência a mais em cima de toda a matriz de acesso já
-- existente (company member, coach dono, runner de autoatendimento) sem
-- reescrever nenhuma delas. Cobre exatamente os 4 papéis exigidos: owner,
-- admin de empresa e coach (via company member permissive policies, que já
-- exigiam companies.status='active' e agora também precisam passar aqui) e
-- corredor (via runner self-service permissive policies, que NUNCA
-- verificavam status de empresa antes — esta é a primeira vez que um
-- corredor vinculado a uma empresa vencida/inativa é bloqueado no banco).
-- Admin global sempre passa. Aluno sem empresa (company_id IS NULL) nunca é
-- afetado.
CREATE POLICY "company must be active and not expired"
  ON public.students AS RESTRICTIVE FOR ALL TO authenticated
  USING (
    public.has_role(auth.uid(), 'admin')
    OR company_id IS NULL
    OR public.company_access_active(company_id)
  )
  WITH CHECK (
    public.has_role(auth.uid(), 'admin')
    OR company_id IS NULL
    OR public.company_access_active(company_id)
  );

CREATE POLICY "company must be active and not expired"
  ON public.tests AS RESTRICTIVE FOR ALL TO authenticated
  USING (
    public.has_role(auth.uid(), 'admin')
    OR public.student_company_access_active(tests.student_id)
  )
  WITH CHECK (
    public.has_role(auth.uid(), 'admin')
    OR public.student_company_access_active(tests.student_id)
  );

CREATE POLICY "company must be active and not expired"
  ON public.training_plans AS RESTRICTIVE FOR ALL TO authenticated
  USING (
    public.has_role(auth.uid(), 'admin')
    OR public.student_company_access_active(training_plans.student_id)
  )
  WITH CHECK (
    public.has_role(auth.uid(), 'admin')
    OR public.student_company_access_active(training_plans.student_id)
  );

-- ═══════════════════════════════════════════════════════════════════════════
-- 8. RPCs de criação de empresa — assinatura muda (novo parâmetro obrigatório
-- _billing_cycle, sem DEFAULT: nenhuma empresa nova nasce sem validade
-- explícita). DROP + CREATE (não apenas CREATE OR REPLACE) porque a lista de
-- parâmetros muda de tipo/posição — trocar via REPLACE deixaria as duas
-- versões coexistindo como overloads, permitindo silenciosamente chamar a
-- assinatura antiga sem ciclo de validade.
-- ═══════════════════════════════════════════════════════════════════════════

DROP FUNCTION IF EXISTS public.create_company_with_plan(TEXT, public.company_plan, TEXT);

CREATE OR REPLACE FUNCTION public.create_company_with_plan(
  _name TEXT,
  _plan public.company_plan,
  _billing_cycle public.company_billing_cycle,
  _slug TEXT DEFAULT NULL
)
RETURNS TABLE (
  id UUID,
  name TEXT,
  slug TEXT,
  status TEXT,
  plan public.company_plan,
  billing_cycle public.company_billing_cycle,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _company_id UUID;
  _expires_at TIMESTAMPTZ;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Autenticação necessária.' USING ERRCODE = '28000';
  END IF;

  IF NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Apenas administradores globais podem criar empresas.' USING ERRCODE = '42501';
  END IF;

  _expires_at := now() + public.company_billing_cycle_interval(_billing_cycle);

  PERFORM set_config('app.company_plan_write_authorized', 'true', true);
  PERFORM set_config('app.company_validity_write_authorized', 'true', true);

  INSERT INTO public.companies (name, slug, created_by, plan, billing_cycle, expires_at)
  VALUES (_name, _slug, auth.uid(), _plan, _billing_cycle, _expires_at)
  RETURNING companies.id INTO _company_id;

  INSERT INTO public.company_plan_history (company_id, previous_plan, new_plan, changed_by, reason, origin)
  VALUES (_company_id, NULL, _plan, auth.uid(), NULL, 'company_creation');

  INSERT INTO public.company_validity_history (company_id, previous_expires_at, new_expires_at, billing_cycle, changed_by, reason, origin)
  VALUES (_company_id, NULL, _expires_at, _billing_cycle, auth.uid(), NULL, 'company_creation');

  PERFORM set_config('app.company_plan_write_authorized', 'false', true);
  PERFORM set_config('app.company_validity_write_authorized', 'false', true);

  RETURN QUERY
    SELECT c.id, c.name, c.slug, c.status, c.plan, c.billing_cycle, c.expires_at, c.created_at
    FROM public.companies c
    WHERE c.id = _company_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.create_company_with_plan(TEXT, public.company_plan, public.company_billing_cycle, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_company_with_plan(TEXT, public.company_plan, public.company_billing_cycle, TEXT) TO authenticated;

DROP FUNCTION IF EXISTS public.create_coach_with_company(UUID, TEXT, public.company_plan);

CREATE OR REPLACE FUNCTION public.create_coach_with_company(
  _user_id UUID,
  _company_name TEXT,
  _plan public.company_plan,
  _billing_cycle public.company_billing_cycle
)
RETURNS TABLE (company_id UUID, company_name TEXT, company_slug TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _company_id UUID;
  _slug TEXT;
  _expires_at TIMESTAMPTZ;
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
  _expires_at := now() + public.company_billing_cycle_interval(_billing_cycle);

  PERFORM set_config('app.company_plan_write_authorized', 'true', true);
  PERFORM set_config('app.company_validity_write_authorized', 'true', true);

  INSERT INTO public.companies (name, slug, created_by, plan, billing_cycle, expires_at)
  VALUES (btrim(_company_name), _slug, _user_id, _plan, _billing_cycle, _expires_at)
  RETURNING id INTO _company_id;

  INSERT INTO public.company_plan_history (company_id, previous_plan, new_plan, changed_by, reason, origin)
  VALUES (_company_id, NULL, _plan, auth.uid(), NULL, 'company_creation');

  INSERT INTO public.company_validity_history (company_id, previous_expires_at, new_expires_at, billing_cycle, changed_by, reason, origin)
  VALUES (_company_id, NULL, _expires_at, _billing_cycle, auth.uid(), NULL, 'company_creation');

  PERFORM set_config('app.company_plan_write_authorized', 'false', true);
  PERFORM set_config('app.company_validity_write_authorized', 'false', true);

  INSERT INTO public.company_members (company_id, user_id, role, can_manage_students, can_manage_training)
  VALUES (_company_id, _user_id, 'owner', true, true);

  RETURN QUERY SELECT c.id, c.name, c.slug FROM public.companies c WHERE c.id = _company_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.create_coach_with_company(UUID, TEXT, public.company_plan, public.company_billing_cycle) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_coach_with_company(UUID, TEXT, public.company_plan, public.company_billing_cycle) TO authenticated;

DROP FUNCTION IF EXISTS public.create_company_and_link_coach(UUID, TEXT, public.company_plan, UUID[]);

CREATE OR REPLACE FUNCTION public.create_company_and_link_coach(
  _coach_user_id UUID,
  _company_name TEXT,
  _plan public.company_plan,
  _billing_cycle public.company_billing_cycle,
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
  _expires_at TIMESTAMPTZ;
  _transferred INT;
  _invalid_students INT;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Autenticação necessária.' USING ERRCODE = '28000';
  END IF;
  IF NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Apenas administradores globais podem executar esta ação.' USING ERRCODE = '42501';
  END IF;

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
  IF _billing_cycle IS NULL THEN
    RAISE EXCEPTION 'Selecione o ciclo de validade da nova empresa.' USING ERRCODE = '22023';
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

  _slug := public.generate_unique_company_slug(_company_name);
  _expires_at := now() + public.company_billing_cycle_interval(_billing_cycle);

  PERFORM set_config('app.company_plan_write_authorized', 'true', true);
  PERFORM set_config('app.company_validity_write_authorized', 'true', true);

  INSERT INTO public.companies (name, slug, created_by, plan, billing_cycle, expires_at)
  VALUES (btrim(_company_name), _slug, _coach_user_id, _plan, _billing_cycle, _expires_at)
  RETURNING id INTO _new_company_id;

  INSERT INTO public.company_plan_history (company_id, previous_plan, new_plan, changed_by, reason, origin)
  VALUES (_new_company_id, NULL, _plan, auth.uid(), NULL, 'company_creation');

  INSERT INTO public.company_validity_history (company_id, previous_expires_at, new_expires_at, billing_cycle, changed_by, reason, origin)
  VALUES (_new_company_id, NULL, _expires_at, _billing_cycle, auth.uid(), NULL, 'company_creation');

  PERFORM set_config('app.company_plan_write_authorized', 'false', true);
  PERFORM set_config('app.company_validity_write_authorized', 'false', true);

  DELETE FROM public.company_members WHERE company_members.user_id = _coach_user_id;

  INSERT INTO public.company_members (company_id, user_id, role, can_manage_students, can_manage_training)
  VALUES (_new_company_id, _coach_user_id, 'owner', true, true);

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

REVOKE EXECUTE ON FUNCTION public.create_company_and_link_coach(UUID, TEXT, public.company_plan, public.company_billing_cycle, UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_company_and_link_coach(UUID, TEXT, public.company_plan, public.company_billing_cycle, UUID[]) TO authenticated;

DROP FUNCTION IF EXISTS public.create_company_for_runner(UUID, TEXT, public.company_plan);

CREATE OR REPLACE FUNCTION public.create_company_for_runner(
  _runner_user_id UUID,
  _company_name TEXT,
  _plan public.company_plan,
  _billing_cycle public.company_billing_cycle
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
  _expires_at TIMESTAMPTZ;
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
  IF _billing_cycle IS NULL THEN
    RAISE EXCEPTION 'Selecione o ciclo de validade da nova empresa.' USING ERRCODE = '22023';
  END IF;

  SELECT s.id INTO _existing_student_id FROM public.students s WHERE s.user_id = _runner_user_id;
  IF _existing_student_id IS NULL THEN
    RAISE EXCEPTION 'Este corredor ainda não tem cadastro de aluno (onboarding não concluído).' USING ERRCODE = '22023';
  END IF;

  _slug := public.generate_unique_company_slug(_company_name);
  _expires_at := now() + public.company_billing_cycle_interval(_billing_cycle);

  PERFORM set_config('app.company_plan_write_authorized', 'true', true);
  PERFORM set_config('app.company_validity_write_authorized', 'true', true);

  INSERT INTO public.companies (name, slug, created_by, plan, billing_cycle, expires_at)
  VALUES (btrim(_company_name), _slug, _runner_user_id, _plan, _billing_cycle, _expires_at)
  RETURNING id INTO _new_company_id;

  INSERT INTO public.company_plan_history (company_id, previous_plan, new_plan, changed_by, reason, origin)
  VALUES (_new_company_id, NULL, _plan, auth.uid(), NULL, 'company_creation');

  INSERT INTO public.company_validity_history (company_id, previous_expires_at, new_expires_at, billing_cycle, changed_by, reason, origin)
  VALUES (_new_company_id, NULL, _expires_at, _billing_cycle, auth.uid(), NULL, 'company_creation');

  PERFORM set_config('app.company_plan_write_authorized', 'false', true);
  PERFORM set_config('app.company_validity_write_authorized', 'false', true);

  UPDATE public.students
  SET company_id = _new_company_id, updated_at = now()
  WHERE id = _existing_student_id;

  RETURN QUERY SELECT c.id, c.name, c.slug, _existing_student_id FROM public.companies c WHERE c.id = _new_company_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.create_company_for_runner(UUID, TEXT, public.company_plan, public.company_billing_cycle) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_company_for_runner(UUID, TEXT, public.company_plan, public.company_billing_cycle) TO authenticated;

-- ═══════════════════════════════════════════════════════════════════════════
-- 9. backfill_coach_companies(): mesma assinatura (0 parâmetros — é um
-- utilitário de migração, não uma ação do admin escolhendo ciclo por
-- treinador), agora também grava billing_cycle='annual' + expires_at
-- (now() + 12 meses) e o histórico de validade correspondente, mesmo
-- critério já usado para hardcodar plan='completo' nesta função.
-- ═══════════════════════════════════════════════════════════════════════════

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
  _expires_at TIMESTAMPTZ;
  _failures TEXT[] := ARRAY[]::TEXT[];
  _still_pending INT;
BEGIN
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
      _expires_at := now() + INTERVAL '12 months';

      PERFORM set_config('app.company_plan_write_authorized', 'true', true);
      PERFORM set_config('app.company_validity_write_authorized', 'true', true);

      INSERT INTO public.companies (name, slug, created_by, plan, billing_cycle, expires_at)
      VALUES (btrim(r.full_name), _slug, r.user_id, 'completo', 'annual', _expires_at)
      RETURNING id INTO _company_id;

      INSERT INTO public.company_plan_history (company_id, previous_plan, new_plan, changed_by, reason, origin)
      VALUES (
        _company_id, NULL, 'completo', NULL,
        'Backfill automático: treinador sem empresa própria.',
        'coach_company_backfill'
      );

      INSERT INTO public.company_validity_history (company_id, previous_expires_at, new_expires_at, billing_cycle, changed_by, reason, origin)
      VALUES (
        _company_id, NULL, _expires_at, 'annual', NULL,
        'Backfill automático: treinador sem empresa própria.',
        'existing_company_backfill'
      );

      PERFORM set_config('app.company_plan_write_authorized', 'false', true);
      PERFORM set_config('app.company_validity_write_authorized', 'false', true);

      INSERT INTO public.company_members (company_id, user_id, role, can_manage_students, can_manage_training)
      VALUES (_company_id, r.user_id, 'owner', true, true);

      user_id := r.user_id;
      company_id := _company_id;
      action := 'created';
      RETURN NEXT;
    EXCEPTION WHEN OTHERS THEN
      _failures := _failures || (r.user_id::text || ': ' || SQLERRM);
    END;
  END LOOP;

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

-- ═══════════════════════════════════════════════════════════════════════════
-- 10. renew_company_access — única via de renovação/alteração de validade.
-- Somente administrador global. Nunca aceita o novo vencimento do cliente:
-- sempre recalcula a partir do vencimento atual (lido dentro da própria
-- função, com lock de linha) ou de now(), conforme a empresa esteja ativa ou
-- vencida no momento da chamada.
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.renew_company_access(
  _company_id UUID,
  _billing_cycle public.company_billing_cycle,
  _reason TEXT DEFAULT NULL
)
RETURNS TABLE (
  id UUID,
  name TEXT,
  slug TEXT,
  status TEXT,
  plan public.company_plan,
  billing_cycle public.company_billing_cycle,
  previous_expires_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _current_expires_at TIMESTAMPTZ;
  _now TIMESTAMPTZ := now();
  _base TIMESTAMPTZ;
  _new_expires_at TIMESTAMPTZ;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Autenticação necessária.' USING ERRCODE = '28000';
  END IF;

  IF NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Apenas administradores globais podem renovar o acesso de uma empresa.' USING ERRCODE = '42501';
  END IF;

  IF _billing_cycle IS NULL THEN
    RAISE EXCEPTION 'Selecione o ciclo de renovação.' USING ERRCODE = '22023';
  END IF;

  -- Lock da linha: evita duas renovações concorrentes lendo o mesmo
  -- "vencimento atual" simultaneamente.
  SELECT c.expires_at INTO _current_expires_at
  FROM public.companies c
  WHERE c.id = _company_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Empresa não encontrada.' USING ERRCODE = '22023';
  END IF;

  -- Ainda ativa (vencimento no futuro): soma ao vencimento atual. Já vencida:
  -- parte da data/hora da própria renovação. O período escolhido pode ser
  -- diferente do ciclo anterior — a empresa passa a valer o novo ciclo daqui
  -- em diante.
  _base := GREATEST(_current_expires_at, _now);
  _new_expires_at := _base + public.company_billing_cycle_interval(_billing_cycle);

  PERFORM set_config('app.company_validity_write_authorized', 'true', true);

  UPDATE public.companies AS c
  SET billing_cycle = _billing_cycle, expires_at = _new_expires_at
  WHERE c.id = _company_id;

  INSERT INTO public.company_validity_history (company_id, previous_expires_at, new_expires_at, billing_cycle, changed_by, reason, origin)
  VALUES (_company_id, _current_expires_at, _new_expires_at, _billing_cycle, auth.uid(), NULLIF(btrim(_reason), ''), 'manual_renewal');

  PERFORM set_config('app.company_validity_write_authorized', 'false', true);

  RETURN QUERY
    SELECT c.id, c.name, c.slug, c.status, c.plan, c.billing_cycle, _current_expires_at, c.expires_at, c.updated_at
    FROM public.companies c
    WHERE c.id = _company_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.renew_company_access(UUID, public.company_billing_cycle, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.renew_company_access(UUID, public.company_billing_cycle, TEXT) TO authenticated;
