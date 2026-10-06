-- Fase 1 dos planos comerciais (Básico / Completo) — fundação de banco.
-- Aditiva: não altera nenhuma tabela, policy ou função de training_plans/tests,
-- nem as policies existentes de companies/company_members.
--
-- Sequência seguida propositalmente (auditoria prévia + requisito de negócio):
--   1) coluna `plan` nullable  ->  2) backfill de empresas existentes para
--   'completo' (não existe plano legado)  ->  3) validação explícita de que
--   nenhuma linha ficou sem plano  ->  4) NOT NULL sem DEFAULT, para que toda
--   empresa nova seja obrigada a informar o plano explicitamente (nunca uma
--   escolha silenciosa).

-- 1. Enum do plano comercial da empresa.
DO $$ BEGIN
  CREATE TYPE public.company_plan AS ENUM ('basico', 'completo');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 2. Enum da origem de uma entrada no histórico de plano. Extensível em fases
-- futuras (ex.: 'upgrade_request_approval', quando a etapa de solicitação de
-- upgrade existir) via ALTER TYPE ... ADD VALUE, mesmo padrão já usado para
-- public.audit_event e public.app_role neste projeto.
DO $$ BEGIN
  CREATE TYPE public.company_plan_change_origin AS ENUM ('company_creation', 'manual');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 3. Coluna nullable temporária.
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS plan public.company_plan;

-- 4. Backfill: toda empresa que já existir até este momento recebe Completo.
UPDATE public.companies SET plan = 'completo' WHERE plan IS NULL;

-- 5. Validação explícita: aborta a migration inteira (nada é aplicado, por
-- estar na mesma transação implícita do script) se alguma linha ficar sem
-- plano — não confia apenas na UPDATE acima ter "funcionado".
DO $$
DECLARE _missing INT;
BEGIN
  SELECT count(*) INTO _missing FROM public.companies WHERE plan IS NULL;
  IF _missing > 0 THEN
    RAISE EXCEPTION 'company_plan backfill incompleto: % empresa(s) sem plano', _missing;
  END IF;
END $$;

-- 6. NOT NULL sem DEFAULT. Deliberado: um INSERT em companies que omita
-- `plan` falha no banco, não só na UI/Zod — não pode existir plano padrão
-- atribuído silenciosamente em nenhuma camada.
ALTER TABLE public.companies ALTER COLUMN plan SET NOT NULL;

-- 7. Histórico append-only de alterações de plano.
CREATE TABLE IF NOT EXISTS public.company_plan_history (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    UUID        NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  previous_plan public.company_plan,
  new_plan      public.company_plan NOT NULL,
  -- SET NULL (não CASCADE): se o usuário responsável for excluído no futuro,
  -- o registro histórico permanece — mesmo raciocínio de companies.created_by.
  changed_by    UUID        REFERENCES auth.users(id) ON DELETE SET NULL,
  reason        TEXT,
  origin        public.company_plan_change_origin NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS company_plan_history_company_id_idx
  ON public.company_plan_history(company_id, created_at DESC);

ALTER TABLE public.company_plan_history ENABLE ROW LEVEL SECURITY;

-- Somente administrador global pode ler o histórico. Sem nenhuma policy de
-- INSERT/UPDATE/DELETE para authenticated/anon: por padrão do RLS, qualquer
-- escrita direta (fora das RPCs abaixo) é negada a esses papéis. A única via
-- de escrita é através das RPCs SECURITY DEFINER abaixo, que rodam com o
-- dono das tabelas (mesmo padrão de approve_coach_application /
-- reject_coach_application) e portanto não dependem de uma policy de escrita
-- aqui.
CREATE POLICY "global admins read company plan history"
  ON public.company_plan_history FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

-- 7b. Trava de banco contra o bypass de auditoria: mesmo a policy "global
-- admins manage companies" (FOR ALL) permitindo a um admin global fazer
-- `UPDATE companies SET plan = ...` direto via PostgREST, isso NUNCA pode
-- acontecer sem passar pelas RPCs abaixo e sem gravar company_plan_history.
-- Mecanismo: uma flag de sessão (GUC transaction-local, "app.*", nunca
-- persiste além da transação corrente) que só as duas RPCs abaixo ligam,
-- exatamente ao redor das escritas que elas mesmas fazem. Qualquer INSERT ou
-- UPDATE de `plan` em companies, ou qualquer escrita em company_plan_history,
-- fora dessa janela é rejeitada — não importa quem está autenticado, nem se
-- RLS permitiria a operação. Isso vale tanto para PostgREST (authenticated)
-- quanto para qualquer código futuro que use o service role diretamente.
CREATE OR REPLACE FUNCTION public.protect_company_plan_column()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE _plan_touched BOOLEAN;
BEGIN
  IF TG_OP = 'INSERT' THEN
    _plan_touched := true;
  ELSE
    _plan_touched := NEW.plan IS DISTINCT FROM OLD.plan;
  END IF;

  IF _plan_touched AND current_setting('app.company_plan_write_authorized', true) IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'companies.plan só pode ser definido/alterado pelas RPCs create_company_with_plan/update_company_plan.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS companies_plan_write_guard ON public.companies;
CREATE TRIGGER companies_plan_write_guard
  BEFORE INSERT OR UPDATE ON public.companies
  FOR EACH ROW EXECUTE FUNCTION public.protect_company_plan_column();

-- Mesma trava para o histórico: nenhuma linha de company_plan_history pode
-- ser inserida ou atualizada fora da mesma janela autorizada pelas RPCs —
-- reforça, no banco, que o histórico é append-only e write-once por linha,
-- mesmo já não existindo nenhuma policy de INSERT/UPDATE/DELETE para essa
-- tabela (RLS já nega as três a authenticated/anon, admin global incluído —
-- só existe a policy de SELECT). Este trigger cobre o caso adicional de um
-- futuro caminho de código usando o service role diretamente, fora da RPC.
--
-- Deliberadamente NÃO cobre DELETE: company_plan_history.company_id tem
-- ON DELETE CASCADE a partir de companies, e um DELETE de uma empresa
-- precisa poder limpar seu próprio histórico por integridade referencial —
-- isso já está fechado para PostgREST pela ausência de qualquer policy de
-- DELETE nesta tabela, então travar o DELETE aqui só quebraria o cascade
-- (inclusive o do service role) sem fechar nenhuma brecha adicional real.
CREATE OR REPLACE FUNCTION public.protect_company_plan_history_writes()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_setting('app.company_plan_write_authorized', true) IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'company_plan_history só pode ser escrita pelas RPCs create_company_with_plan/update_company_plan.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS company_plan_history_write_guard ON public.company_plan_history;
CREATE TRIGGER company_plan_history_write_guard
  BEFORE INSERT OR UPDATE ON public.company_plan_history
  FOR EACH ROW EXECUTE FUNCTION public.protect_company_plan_history_writes();

-- 8. RPC: criação de empresa com plano obrigatório + histórico inicial,
-- atômicos (uma única função PL/pgSQL = uma única transação implícita).
-- Usa auth.uid() internamente (não um parâmetro de ator vindo do cliente) —
-- deve ser chamada com o client autenticado do usuário (sessão real), nunca
-- com o service role, para que auth.uid() resolva corretamente. Falha
-- explicitamente se auth.uid() for nulo (chamada não autenticada), antes de
-- checar o papel.
-- _slug por último com DEFAULT NULL (mesma convenção de _notes em
-- reject_coach_application): permite que o campo genuinamente opcional
-- fique ausente na chamada, deixando o Postgres aplicar NULL, em vez de
-- exigir que o cliente sempre envie a chave explicitamente.
CREATE OR REPLACE FUNCTION public.create_company_with_plan(
  _name TEXT,
  _plan public.company_plan,
  _slug TEXT DEFAULT NULL
)
RETURNS TABLE (
  id UUID,
  name TEXT,
  slug TEXT,
  status TEXT,
  plan public.company_plan,
  created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE _company_id UUID;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Autenticação necessária.' USING ERRCODE = '28000';
  END IF;

  IF NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Apenas administradores globais podem criar empresas.' USING ERRCODE = '42501';
  END IF;

  -- is_local=true: a flag some sozinha ao fim desta transação, mesmo se algo
  -- abaixo levantar exceção antes do RESET explícito.
  PERFORM set_config('app.company_plan_write_authorized', 'true', true);

  -- "companies.id" (não "id" bare): RETURNS TABLE declara id/name/slug/status/
  -- plan/created_at como variáveis OUT implícitas neste escopo PL/pgSQL, que
  -- colidiriam com as colunas de mesmo nome em qualquer referência não
  -- qualificada — sem o prefixo, "RETURNING id" é ambíguo entre a coluna e a
  -- variável OUT "id".
  INSERT INTO public.companies (name, slug, created_by, plan)
  VALUES (_name, _slug, auth.uid(), _plan)
  RETURNING companies.id INTO _company_id;

  INSERT INTO public.company_plan_history (company_id, previous_plan, new_plan, changed_by, reason, origin)
  VALUES (_company_id, NULL, _plan, auth.uid(), NULL, 'company_creation');

  PERFORM set_config('app.company_plan_write_authorized', 'false', true);

  RETURN QUERY
    SELECT c.id, c.name, c.slug, c.status, c.plan, c.created_at
    FROM public.companies c
    WHERE c.id = _company_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.create_company_with_plan(TEXT, public.company_plan, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_company_with_plan(TEXT, public.company_plan, TEXT) TO authenticated;

-- 9. RPC: alteração manual de plano + histórico, atômicos. O plano anterior
-- é sempre lido dentro da própria função (nunca aceito como entrada do
-- cliente). Rejeita alteração para o mesmo plano já vigente. Falha
-- explicitamente se auth.uid() for nulo, antes de checar o papel.
CREATE OR REPLACE FUNCTION public.update_company_plan(
  _company_id UUID,
  _new_plan public.company_plan,
  _reason TEXT DEFAULT NULL
)
RETURNS TABLE (
  id UUID,
  name TEXT,
  slug TEXT,
  status TEXT,
  plan public.company_plan,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE _current_plan public.company_plan;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Autenticação necessária.' USING ERRCODE = '28000';
  END IF;

  IF NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Apenas administradores globais podem alterar o plano de uma empresa.' USING ERRCODE = '42501';
  END IF;

  -- Lock da linha: evita condição de corrida entre duas alterações
  -- concorrentes lendo o mesmo "plano anterior" simultaneamente.
  SELECT c.plan INTO _current_plan
  FROM public.companies c
  WHERE c.id = _company_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Empresa não encontrada.';
  END IF;

  IF _current_plan = _new_plan THEN
    RAISE EXCEPTION 'A empresa já está no Plano %.', _new_plan;
  END IF;

  PERFORM set_config('app.company_plan_write_authorized', 'true', true);

  -- Mesmo motivo do INSERT em create_company_with_plan: RETURNS TABLE cria
  -- uma variável OUT "id" implícita, então o WHERE precisa de um alias
  -- explícito para não colidir com ela.
  UPDATE public.companies AS c SET plan = _new_plan WHERE c.id = _company_id;

  INSERT INTO public.company_plan_history (company_id, previous_plan, new_plan, changed_by, reason, origin)
  VALUES (_company_id, _current_plan, _new_plan, auth.uid(), NULLIF(btrim(_reason), ''), 'manual');

  PERFORM set_config('app.company_plan_write_authorized', 'false', true);

  RETURN QUERY
    SELECT c.id, c.name, c.slug, c.status, c.plan, c.created_at, c.updated_at
    FROM public.companies c
    WHERE c.id = _company_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.update_company_plan(UUID, public.company_plan, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_company_plan(UUID, public.company_plan, TEXT) TO authenticated;
