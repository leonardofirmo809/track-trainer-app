-- Fase 2 dos planos comerciais: bloqueia a CRIAÇÃO de novas planilhas de
-- 10/21/42 km para empresas no Plano Básico. Aditiva: não altera nenhuma
-- policy existente de training_plans, não toca tests/company_plan_history,
-- não bloqueia SELECT nem UPDATE de linhas já existentes.
--
-- Mecanismo: uma POLICY RESTRICTIVE, escopada só a FOR INSERT. Policies
-- restritivas são combinadas com AND sobre as policies permissivas do mesmo
-- comando — ou seja, isto ADICIONA uma exigência a mais em cima do que as
-- policies permissivas já existentes (coach inserts own plans, runner
-- inserts own plans, company member manages plans) já concedem, sem
-- reescrever nenhuma delas. Por ser escopada a FOR INSERT, nunca é avaliada
-- em UPDATE/DELETE/SELECT — é o motivo pelo qual planilhas existentes
-- continuam editáveis/personalizáveis mesmo após um downgrade: modificar o
-- registro que já existe é sempre um UPDATE nesta base de código (nenhum
-- fluxo faz DELETE+INSERT para "editar"), então esta policy nunca entra em
-- jogo para elas. Reescrever a policy "company member manages plans"
-- (FOR ALL, com USING = WITH CHECK) diretamente teria o risco real de também
-- passar a exigir a condição em UPDATE, quebrando exatamente o requisito de
-- preservar planilhas existentes — por isso a policy nova, e não uma edição
-- das antigas.
--
-- Função central, reaproveitável tanto pela policy quanto por qualquer RPC
-- futura: mesmo raciocínio de company_plan_allows_new_training_plan.
CREATE OR REPLACE FUNCTION public.company_plan_allows_new_training_plan(
  _company_id uuid,
  _plan_type public.plan_type
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    -- Administrador global: sempre liberado, em qualquer distância/empresa —
    -- mesma precedência de canCreateTrainingPlan (training-plan-access.ts).
    -- Sem isto, um admin global usando a própria sessão autenticada (fora do
    -- caminho normal via service role) seria incorretamente bloqueado por
    -- esta RESTRICTIVE policy.
    public.has_role(auth.uid(), 'admin')
    -- Aluno sem empresa: acesso completo (fora do escopo da regra comercial).
    OR _company_id IS NULL
    -- 0–5 km nunca é restrito, em nenhum plano.
    OR _plan_type = '5km'
    -- Empresa no Plano Completo: todas as distâncias liberadas.
    OR EXISTS (
      SELECT 1 FROM public.companies c
      WHERE c.id = _company_id AND c.plan = 'completo'
    );
$$;

-- SECURITY DEFINER é necessário aqui pelo mesmo motivo de is_company_member:
-- esta função é avaliada dentro de uma RLS policy no contexto do papel
-- authenticated, inclusive para um corredor de autoatendimento cujo aluno
-- tenha company_id preenchido — um corredor não é company_members, então,
-- sem SECURITY DEFINER, a subquery em public.companies aqui dentro seria
-- filtrada pela RLS de companies (que só permite leitura a membros/admin) e
-- sempre retornaria vazio para ele, bloqueando incorretamente até empresas
-- no Plano Completo.
REVOKE EXECUTE ON FUNCTION public.company_plan_allows_new_training_plan(UUID, public.plan_type) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.company_plan_allows_new_training_plan(UUID, public.plan_type) TO authenticated;

-- A policy em si: aplica a função acima ao company_id do ALUNO (nunca de um
-- valor solto), resolvido por subquery a partir de training_plans.student_id
-- — não existe (e não deve existir) nenhuma forma de o cliente informar
-- company_id diretamente nesta tabela.
CREATE POLICY "company plan gates new training plan distance"
  ON public.training_plans
  AS RESTRICTIVE
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.company_plan_allows_new_training_plan(
      (SELECT s.company_id FROM public.students s WHERE s.id = training_plans.student_id),
      training_plans.plan_type
    )
  );
