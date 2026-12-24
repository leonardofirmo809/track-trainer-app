-- Desfaz 20261225120000_company_training_criteria. NÃO é uma migration. Apaga os critérios
-- escolhidos pelas assessorias. Volte antes a versão anterior do app.
-- Depois: npx supabase migration repair --linked --status reverted 20261225120000
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP TABLE public.company_training_criteria;
COMMIT;
