-- Critérios de cada assessoria para avaliar os treinos. Sem linha, valem os padrões do
-- app (DEFAULT_CRITERIA em src/lib/training-match.ts). Só cria uma tabela.
CREATE TABLE public.company_training_criteria (
  company_id     uuid        PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  -- % do previsto a partir da qual o treino conta como feito.
  done_percent   smallint    NOT NULL CHECK (done_percent BETWEEN 50 AND 100),
  -- Faixa, em % do previsto, em que a corrida é ligada ao treino sem perguntar.
  match_min      smallint    NOT NULL CHECK (match_min BETWEEN 10 AND 100),
  match_max      smallint    NOT NULL CHECK (match_max BETWEEN 100 AND 300),
  -- Diferença do ritmo médio, em segundos por km, que ainda é o ritmo previsto.
  pace_tolerance smallint    NOT NULL CHECK (pace_tolerance BETWEEN 0 AND 120),
  updated_by     uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX company_training_criteria_updated_by ON public.company_training_criteria (updated_by);
ALTER TABLE public.company_training_criteria ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.company_training_criteria FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.company_training_criteria TO service_role;
