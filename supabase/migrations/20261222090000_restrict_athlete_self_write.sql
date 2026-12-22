-- Fecha escritas indevidas do atleta (runner) no próprio cadastro e esconde
-- as observações do treinador. Só regras de acesso: não altera dados.
--
-- ORDEM: publicar o app ANTES de aplicar. O app antigo faz select("*") em
-- students, que passa a falhar após o item 3 (a coluna notes deixa de ser
-- legível pela API). O app novo funciona com e sem esta migration.
--
-- Problemas confirmados em banco local, via chamada direta à API:
--   * "runner updates own student" só fixava user_id e coach_id IS NULL na
--     linha resultante: o atleta podia trocar o próprio company_id (entrar no
--     roster de outra assessoria) ou zerar coach_id (largar o treinador);
--   * "runner inserts own student" aceitava qualquer company_id;
--   * "runner deletes own student" apagava, em cascata, planos e testes do
--     treinador.
-- "Autônomo" = sem treinador E sem assessoria. Só ele escreve direto em
-- students. Quem tem vínculo passa pelas server functions.

-- ── 1. students ─────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "runner inserts own student" ON public.students;
CREATE POLICY "runner inserts own student"
  ON public.students FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid() AND coach_id IS NULL AND company_id IS NULL
    AND public.has_role(auth.uid(), 'runner')
  );

DROP POLICY IF EXISTS "runner updates own student" ON public.students;
CREATE POLICY "runner updates own student"
  ON public.students FOR UPDATE TO authenticated
  USING (user_id = auth.uid() AND coach_id IS NULL AND company_id IS NULL)
  WITH CHECK (user_id = auth.uid() AND coach_id IS NULL AND company_id IS NULL);

DROP POLICY IF EXISTS "runner deletes own student" ON public.students;
CREATE POLICY "runner deletes own student"
  ON public.students FOR DELETE TO authenticated
  USING (user_id = auth.uid() AND coach_id IS NULL AND company_id IS NULL);

-- ── 2. training_plans ───────────────────────────────────────────────────────
-- Atleta com treinador não cria, altera nem apaga planos, nem os que não têm
-- coach_id: um plano próprio mais recente encobriria o do treinador. Atleta
-- ligado a assessoria mas sem treinador continua como antes.
DROP POLICY IF EXISTS "runner inserts own plans" ON public.training_plans;
CREATE POLICY "runner inserts own plans"
  ON public.training_plans FOR INSERT TO authenticated
  WITH CHECK (
    training_plans.coach_id IS NULL
    AND EXISTS (
      SELECT 1 FROM public.students s
      WHERE s.id = training_plans.student_id AND s.user_id = auth.uid() AND s.coach_id IS NULL
    )
  );

DROP POLICY IF EXISTS "runner updates own plans" ON public.training_plans;
CREATE POLICY "runner updates own plans"
  ON public.training_plans FOR UPDATE TO authenticated
  USING (
    training_plans.coach_id IS NULL
    AND EXISTS (
      SELECT 1 FROM public.students s
      WHERE s.id = training_plans.student_id AND s.user_id = auth.uid() AND s.coach_id IS NULL
    )
  )
  WITH CHECK (
    training_plans.coach_id IS NULL
    AND EXISTS (
      SELECT 1 FROM public.students s
      WHERE s.id = training_plans.student_id AND s.user_id = auth.uid() AND s.coach_id IS NULL
    )
  );

DROP POLICY IF EXISTS "runner deletes own plans" ON public.training_plans;
CREATE POLICY "runner deletes own plans"
  ON public.training_plans FOR DELETE TO authenticated
  USING (
    training_plans.coach_id IS NULL
    AND EXISTS (
      SELECT 1 FROM public.students s
      WHERE s.id = training_plans.student_id AND s.user_id = auth.uid() AND s.coach_id IS NULL
    )
  );

-- ── 3. students.notes fora da API ───────────────────────────────────────────
-- RLS filtra linhas, não colunas. A leitura passa a ser concedida coluna a
-- coluna, sem notes; a equipe lê pela server function getStudentNotes.
-- Consequência: coluna NOVA em students precisa de
--   GRANT SELECT (coluna) ON public.students TO authenticated;
REVOKE SELECT ON public.students FROM anon, authenticated;
GRANT SELECT (
  id, coach_id, user_id, company_id, full_name, email, phone, birth_date, gender,
  goal, level, target_distance, injury_history, created_at, updated_at
) ON public.students TO anon, authenticated;
