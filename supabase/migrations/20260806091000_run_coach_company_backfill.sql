-- Executa o backfill de empresas para treinadores existentes sem empresa.
-- Em transação separada da migration anterior de propósito: o Postgres não
-- permite usar um valor de enum (company_plan_change_origin.'coach_company_backfill')
-- na mesma transação em que ele foi adicionado via ALTER TYPE ... ADD VALUE.
--
-- Sem sessão autenticada neste contexto (auth.uid() IS NULL) — a própria
-- função permite isso deliberadamente apenas para execução em migration; ver
-- comentário em backfill_coach_companies().
SELECT public.backfill_coach_companies();
