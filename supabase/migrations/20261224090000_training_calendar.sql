-- Calendário de treinos. Só cria objetos calendar_*: não lê nem altera planilhas,
-- alunos ou a integração Garmin. Acesso apenas pelo backend, que confere quem é
-- o treinador ou o atleta em cada chamada.

CREATE TABLE public.calendar_workouts (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id   uuid        NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  workout_date date        NOT NULL,
  -- Dia marcado pelo treinador, quando o atleta adiantou: ele só pode voltar até aqui.
  advanced_from date,
  -- Ordem dentro do dia.
  position     smallint    NOT NULL DEFAULT 99,
  -- Cópia própria do treino: { code, type, zones, sections, note?, planned? }.
  workout      jsonb       NOT NULL
               CHECK (jsonb_typeof(workout) = 'object' AND octet_length(workout::text) <= 40000),
  -- De onde veio, ex.: 10km:1:2:2026-12-28:1:T02. Nulo = criado ou copiado à mão.
  source       text        CHECK (length(source) BETWEEN 1 AND 120),
  -- Marcado à mão. Corridas da Garmin contam sem mudar esta linha.
  completed_at timestamptz,
  created_by   uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  -- O mesmo treino da mesma aplicação não entra duas vezes.
  CONSTRAINT calendar_workouts_once UNIQUE (student_id, source)
);
CREATE INDEX calendar_workouts_student_date ON public.calendar_workouts (student_id, workout_date);
CREATE INDEX calendar_workouts_created_by ON public.calendar_workouts (created_by);
ALTER TABLE public.calendar_workouts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.calendar_workouts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.calendar_workouts TO service_role;

CREATE TABLE public.calendar_library (
  id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Da assessoria; nulo = só de quem criou.
  company_id uuid        REFERENCES public.companies(id) ON DELETE CASCADE,
  created_by uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  name       text        NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  workout    jsonb       NOT NULL
             CHECK (jsonb_typeof(workout) = 'object' AND octet_length(workout::text) <= 40000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX calendar_library_company ON public.calendar_library (company_id);
CREATE INDEX calendar_library_created_by ON public.calendar_library (created_by);
ALTER TABLE public.calendar_library ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.calendar_library FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.calendar_library TO service_role;

-- Muda dia e ordem de uma vez só. Nulo = o treino mudou desde que a tela o leu
-- (_seen) ou não é deste aluno; nada é gravado.
CREATE FUNCTION public.calendar_move_workout(
  _student uuid, _id uuid, _seen timestamptz, _date date, _order uuid[], _athlete boolean)
RETURNS timestamptz
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE _now timestamptz := clock_timestamp();
BEGIN
  UPDATE public.calendar_workouts SET workout_date = _date, position = 99, updated_at = _now,
         advanced_from = CASE WHEN _athlete AND _date < COALESCE(advanced_from, workout_date)
                              THEN COALESCE(advanced_from, workout_date) END
   WHERE id = _id AND student_id = _student AND updated_at = _seen;
  IF NOT FOUND THEN RETURN NULL; END IF;
  -- Só a ordem dos vizinhos: não conta como mudança deles.
  UPDATE public.calendar_workouts w SET position = o.n
    FROM unnest(_order) WITH ORDINALITY AS o(id, n)
   WHERE w.id = o.id AND w.student_id = _student AND w.workout_date = _date;
  RETURN _now;
END $$;
REVOKE ALL ON FUNCTION public.calendar_move_workout(uuid, uuid, timestamptz, date, uuid[], boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.calendar_move_workout(uuid, uuid, timestamptz, date, uuid[], boolean)
  TO service_role;
