-- Integridade das corridas recebidas. Só toca em objetos garmin_*; nenhuma corrida
-- gravada é alterada ou apagada aqui, e as funções da versão anterior continuam.
--
-- A Garmin não informa quando uma atividade mudou. O único sinal documentado é
-- "manual": só existe na atividade criada ou editada à mão no Garmin Connect, ou seja,
-- depois da versão do relógio. Fora disso não há como saber qual versão é a mais nova:
-- ficam as duas (a gravada e a outra em garmin_activity_issues) até alguém decidir.
-- O que vale para os indicadores está na visão garmin_runs.

-- ── 1. Identidade e composição ──────────────────────────────────────────────
ALTER TABLE public.garmin_activities
  -- Nulos e padrões valem para as corridas recebidas antes desta migration.
  ADD COLUMN activity_id       bigint,
  ADD COLUMN is_parent         boolean NOT NULL DEFAULT false,
  ADD COLUMN parent_summary_id text    CHECK (length(parent_summary_id) <= 200),
  -- false = o mesmo esforço já conta em outra linha (atividade principal x partes).
  ADD COLUMN counted           boolean NOT NULL DEFAULT true;
CREATE INDEX garmin_activities_activity_id ON public.garmin_activities (user_id, activity_id);
CREATE INDEX garmin_activities_parent ON public.garmin_activities (user_id, parent_summary_id)
  WHERE parent_summary_id IS NOT NULL;

-- ── 2. Inconsistências ──────────────────────────────────────────────────────
-- Some junto com a corrida: retirar o consentimento ou desconectar apaga tudo.
CREATE TABLE public.garmin_activity_issues (
  id               bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at       timestamptz NOT NULL DEFAULT now(),
  user_id          uuid        NOT NULL,
  summary_id       text        NOT NULL,
  -- conflict = outra versão, e não dá para saber qual é a mais nova (está em data);
  -- replaced = versão do relógio de uma corrida editada à mão (está em data; 30 dias);
  -- overlap  = outra corrida no mesmo horário, talvez a mesma gravada em dois aparelhos;
  -- details  = só os dados extras ou os detalhes são diferentes; não muda indicador.
  kind             text        NOT NULL CHECK (kind IN ('conflict', 'replaced', 'overlap', 'details')),
  other_summary_id text        NOT NULL DEFAULT '',
  -- Só os dados básicos da outra versão; nunca detalhes, trajeto ou nome.
  data             jsonb       NOT NULL DEFAULT '{}'
                               CHECK (jsonb_typeof(data) = 'object' AND octet_length(data::text) <= 1000),
  -- Nome dos campos diferentes, sem os valores.
  changed          text[]      NOT NULL DEFAULT '{}',
  state            text        NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'later', 'resolved')),
  UNIQUE (user_id, summary_id, kind, other_summary_id, data),
  FOREIGN KEY (user_id, summary_id)
    REFERENCES public.garmin_activities (user_id, summary_id) ON DELETE CASCADE
);
CREATE INDEX garmin_activity_issues_created_at ON public.garmin_activity_issues (created_at);
ALTER TABLE public.garmin_activity_issues ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.garmin_activity_issues FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.garmin_activity_issues TO service_role;

-- O que uma pessoa decidiu sobre a corrida. Fica fora de garmin_activities: o que veio
-- da Garmin não muda, e um aviso novo não desfaz a decisão.
CREATE TABLE public.garmin_run_choices (
  user_id    uuid    NOT NULL,
  summary_id text    NOT NULL,
  -- Fora dos indicadores, sem apagar.
  discarded  boolean NOT NULL DEFAULT false,
  -- A versão escolhida, com os mesmos campos de garmin_activity_issues.data.
  version    jsonb   CHECK (jsonb_typeof(version) = 'object' AND octet_length(version::text) <= 1000),
  PRIMARY KEY (user_id, summary_id),
  FOREIGN KEY (user_id, summary_id)
    REFERENCES public.garmin_activities (user_id, summary_id) ON DELETE CASCADE
);
ALTER TABLE public.garmin_run_choices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.garmin_run_choices FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.garmin_run_choices TO service_role;

-- As corridas como valem para os indicadores. É daqui que as telas leem.
--
-- Entre versões sem ordem conhecida, e enquanto ninguém escolhe, vale a editada à mão;
-- se empatar, a de menor distância e depois a de menor duração. É uma regra provisória:
-- não depende de qual chegou primeiro e não aumenta o volume do atleta.
CREATE VIEW public.garmin_runs WITH (security_invoker = true) AS
SELECT a.user_id, a.summary_id,
  COALESCE(v.data->>'activity_type', a.activity_type) AS activity_type,
  COALESCE((v.data->>'started_at')::timestamptz, a.started_at) AS started_at,
  COALESCE((v.data->>'local_date')::date, a.local_date) AS local_date,
  COALESCE((v.data->>'duration_seconds')::integer, a.duration_seconds) AS duration_seconds,
  COALESCE((v.data->>'distance_meters')::numeric, a.distance_meters) AS distance_meters,
  COALESCE((v.data->>'avg_heart_rate')::smallint, a.avg_heart_rate) AS avg_heart_rate,
  COALESCE((v.data->>'utc_offset_seconds')::integer, a.utc_offset_seconds) AS utc_offset_seconds,
  COALESCE((v.data->>'is_manual')::boolean, a.is_manual) AS is_manual,
  a.device_name,
  a.counted AND NOT COALESCE(c.discarded, false) AS counted,
  COALESCE(c.discarded, false) AS discarded,
  l.summary_id IS NOT NULL AS linked,
  l.workout_ref, l.planned, l.is_manual AS link_manual
FROM public.garmin_activities a
LEFT JOIN public.garmin_run_choices c ON c.user_id = a.user_id AND c.summary_id = a.summary_id
LEFT JOIN public.garmin_run_links l ON l.user_id = a.user_id AND l.summary_id = a.summary_id
LEFT JOIN LATERAL (
  SELECT x.data FROM (
    SELECT i.data,
      ROW(NOT (i.data->>'is_manual')::boolean,
        COALESCE((i.data->>'distance_meters')::numeric, a.distance_meters, 1e9),
        COALESCE((i.data->>'duration_seconds')::integer, a.duration_seconds),
        COALESCE((i.data->>'started_at')::timestamptz, a.started_at),
        COALESCE((i.data->>'avg_heart_rate')::integer, a.avg_heart_rate::integer, 0),
        COALESCE(i.data->>'activity_type', a.activity_type)) AS rank
    FROM public.garmin_activity_issues i
    WHERE i.user_id = a.user_id AND i.summary_id = a.summary_id
      AND i.kind = 'conflict' AND i.state <> 'resolved') x
  WHERE x.rank < ROW(NOT a.is_manual, COALESCE(a.distance_meters, 1e9), a.duration_seconds,
    a.started_at, COALESCE(a.avg_heart_rate::integer, 0), a.activity_type)
  ORDER BY x.rank LIMIT 1
) p ON c.version IS NULL
LEFT JOIN LATERAL (SELECT COALESCE(c.version, p.data) AS data) v ON true;
REVOKE ALL ON public.garmin_runs FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.garmin_runs TO service_role;

-- ── 3. Receber uma corrida ──────────────────────────────────────────────────
-- _run usa os nomes das colunas. Devolve: saved, updated, duplicate, stale, conflict
-- ou not_allowed. A trava no consentimento põe em fila os avisos do mesmo atleta.
CREATE FUNCTION public.garmin_receive_activity(_user uuid, _run jsonb) RETURNS text
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  _basic constant text[] := ARRAY['activity_type', 'started_at', 'local_date', 'duration_seconds',
    'distance_meters', 'avg_heart_rate', 'utc_offset_seconds', 'is_manual'];
  _extra constant text[] := ARRAY['max_heart_rate', 'max_speed', 'avg_cadence', 'max_cadence',
    'elevation_gain', 'elevation_loss', 'calories', 'steps', 'device_name'];
  _changed text[];
  _new public.garmin_activities;
  _old public.garmin_activities;
  _row public.garmin_activities;
  _n jsonb;
  _o jsonb;
  _differs boolean;
  _result text;
  _parent text;
  _keep_parent boolean;
  _pinned boolean;
BEGIN
  PERFORM 1 FROM public.garmin_consents
   WHERE user_id = _user AND purpose = 'activities' AND revoked_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_allowed'; END IF;
  PERFORM 1 FROM public.garmin_consents
   WHERE user_id = _user AND purpose = 'activity_details' AND revoked_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    _run := _run - _extra;
  END IF;
  _new := jsonb_populate_record(NULL::public.garmin_activities, _run);
  _new.user_id := _user;
  _new.received_at := now();
  _new.is_manual := COALESCE(_new.is_manual, false);
  _new.is_parent := COALESCE(_new.is_parent, false);
  _new.counted := true;

  SELECT * INTO _old FROM public.garmin_activities
   WHERE user_id = _user AND summary_id = _new.summary_id;
  -- A mesma atividade com outro resumo. Partes de uma composta ficam de fora: não está
  -- documentado se cada uma tem o próprio activityId.
  IF NOT FOUND AND _new.activity_id IS NOT NULL
     AND NOT _new.is_parent AND _new.parent_summary_id IS NULL THEN
    SELECT * INTO _old FROM public.garmin_activities
     WHERE user_id = _user AND activity_id = _new.activity_id
       AND NOT is_parent AND parent_summary_id IS NULL
     ORDER BY received_at LIMIT 1;
  END IF;

  IF _old.user_id IS NULL THEN
    INSERT INTO public.garmin_activities SELECT _new.*;
    _row := _new;
    _result := 'saved';
  ELSE
    _n := to_jsonb(_new);
    _o := to_jsonb(_old);
    -- Campo que falta de um lado não é diferença: é uma atualização parcial.
    SELECT COALESCE(array_agg(k), '{}') INTO _changed FROM unnest(_basic || _extra) k
     WHERE k <> 'is_manual' AND _o->>k IS NOT NULL AND _n->>k IS NOT NULL AND _o->k <> _n->k;
    _differs := _changed <> '{}';
    _pinned := EXISTS (SELECT 1 FROM public.garmin_run_choices
      WHERE user_id = _user AND summary_id = _old.summary_id AND version IS NOT NULL);
    -- Com uma versão já escolhida por alguém, nem a editada entra sozinha: vira pergunta.
    IF _differs AND (_old.is_manual = _new.is_manual OR (_pinned AND _new.is_manual)) THEN
      INSERT INTO public.garmin_activity_issues (user_id, summary_id, kind, data, changed)
      SELECT _user, _old.summary_id, CASE WHEN _changed && _basic THEN 'conflict' ELSE 'details' END,
        CASE WHEN _changed && _basic THEN jsonb_object_agg(k, _n->k) ELSE jsonb_build_object('changed', _changed) END, _changed
      FROM unnest(_basic) k
      ON CONFLICT DO NOTHING;
      -- Uma versão que já era conhecida não é novidade, nem reabre o que foi resolvido.
      RETURN CASE WHEN FOUND THEN 'conflict' ELSE 'duplicate' END;
    END IF;
    IF _differs THEN
      -- A do relógio é sempre anterior à editada, chegue antes ou depois dela.
      INSERT INTO public.garmin_activity_issues (user_id, summary_id, kind, data, changed)
      SELECT _user, _old.summary_id, 'replaced',
        jsonb_object_agg(k, CASE WHEN _new.is_manual THEN _o->k ELSE _n->k END), _changed
      FROM unnest(_basic) k
      ON CONFLICT DO NOTHING;
    END IF;
    IF _differs AND _new.is_manual THEN
      -- Versões do relógio que esperavam decisão: a editada é posterior a todas.
      UPDATE public.garmin_activity_issues SET kind = 'replaced', created_at = now()
       WHERE user_id = _user AND summary_id = _old.summary_id
         AND kind = 'conflict' AND state <> 'resolved' AND data->'is_manual' = 'false';
      _row := jsonb_populate_record(NULL::public.garmin_activities, _o || jsonb_strip_nulls(_n));
      _result := 'updated';
    ELSE
      -- Iguais, ou uma versão do relógio que chegou depois da editada: só completa.
      _row := jsonb_populate_record(NULL::public.garmin_activities, _n || jsonb_strip_nulls(_o));
      _row.is_manual := _old.is_manual OR _new.is_manual;
      _result := CASE WHEN _differs THEN 'stale' ELSE 'updated' END;
    END IF;
    _row.summary_id := _old.summary_id;
    _row.received_at := _old.received_at;
    _row.is_parent := _old.is_parent OR _new.is_parent;
    _row.counted := _old.counted;
    IF _row IS NOT DISTINCT FROM _old THEN
      RETURN CASE WHEN _differs THEN 'stale' ELSE 'duplicate' END;
    END IF;
    _row.received_at := now();
    UPDATE public.garmin_activities SET
      activity_type = _row.activity_type, started_at = _row.started_at,
      local_date = _row.local_date, duration_seconds = _row.duration_seconds,
      distance_meters = _row.distance_meters, avg_heart_rate = _row.avg_heart_rate,
      utc_offset_seconds = _row.utc_offset_seconds, is_manual = _row.is_manual,
      received_at = _row.received_at, activity_id = _row.activity_id,
      is_parent = _row.is_parent, parent_summary_id = _row.parent_summary_id,
      max_heart_rate = _row.max_heart_rate, max_speed = _row.max_speed,
      avg_cadence = _row.avg_cadence, max_cadence = _row.max_cadence,
      elevation_gain = _row.elevation_gain, elevation_loss = _row.elevation_loss,
      calories = _row.calories, steps = _row.steps, device_name = _row.device_name
    WHERE user_id = _user AND summary_id = _old.summary_id;
    -- Os detalhes se ligam à corrida pelo início.
    IF _row.started_at <> _old.started_at THEN
      UPDATE public.garmin_run_details d SET started_at = _row.started_at
       WHERE d.user_id = _user AND d.started_at = _old.started_at
         AND NOT EXISTS (SELECT 1 FROM public.garmin_run_details x
                          WHERE x.user_id = _user AND x.started_at = _row.started_at);
    END IF;
  END IF;

  -- Atividade composta: contam as partes ou a principal, nunca as duas, em qualquer
  -- ordem de chegada. Contam as partes, a não ser que alguém já tenha dito à mão de
  -- qual treino é a principal.
  _parent := COALESCE(_row.parent_summary_id, _row.summary_id);
  IF EXISTS (SELECT 1 FROM public.garmin_activities WHERE user_id = _user AND summary_id = _parent)
     AND EXISTS (SELECT 1 FROM public.garmin_activities WHERE user_id = _user AND parent_summary_id = _parent)
  THEN
    _keep_parent := EXISTS (SELECT 1 FROM public.garmin_run_links
      WHERE user_id = _user AND summary_id = _parent AND is_manual);
    UPDATE public.garmin_activities SET counted = ((summary_id = _parent) = _keep_parent)
     WHERE user_id = _user AND (summary_id = _parent OR parent_summary_id = _parent)
       AND counted <> ((summary_id = _parent) = _keep_parent);
    IF NOT _keep_parent THEN
      DELETE FROM public.garmin_run_links WHERE user_id = _user AND summary_id = _parent;
    END IF;
  END IF;

  -- Duas corridas no mesmo horário: pode ser a mesma, de dois aparelhos. Ficam as duas.
  IF _result <> 'stale' THEN
    INSERT INTO public.garmin_activity_issues (user_id, summary_id, kind, other_summary_id)
    SELECT _user, a.summary_id, 'overlap', b.summary_id
      FROM public.garmin_activities a
      JOIN public.garmin_activities b ON b.user_id = a.user_id AND b.summary_id <> a.summary_id AND b.counted
     WHERE a.user_id = _user AND a.summary_id = _row.summary_id AND a.counted
       AND b.started_at BETWEEN a.started_at - interval '2 days' AND a.started_at + interval '2 days'
       AND LEAST(a.duration_seconds, b.duration_seconds) > 0
       AND 2 * extract(epoch FROM
             LEAST(a.started_at + make_interval(secs => a.duration_seconds),
                   b.started_at + make_interval(secs => b.duration_seconds))
             - GREATEST(a.started_at, b.started_at)) > LEAST(a.duration_seconds, b.duration_seconds)
       AND NOT EXISTS (SELECT 1 FROM public.garmin_activity_issues i
             WHERE i.user_id = _user AND i.kind = 'overlap'
               AND i.summary_id = b.summary_id AND i.other_summary_id = a.summary_id)
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN _result;
END $$;
REVOKE ALL ON FUNCTION public.garmin_receive_activity(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.garmin_receive_activity(uuid, jsonb) TO service_role;

-- ── 4. Receber os detalhes ──────────────────────────────────────────────────
-- [parciais, curvas, segundos cobertos, voltas]
CREATE FUNCTION public.garmin_details_size(_details jsonb) RETURNS integer[]
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT ARRAY[
    COALESCE(jsonb_array_length(_details->'splits'), 0),
    (SELECT count(*) FROM jsonb_object_keys(COALESCE(_details->'curves', '{}')))::integer,
    COALESCE((SELECT max(jsonb_array_length(c.value)) FROM jsonb_each(_details->'curves') c), 0)
      * COALESCE((_details->>'step')::integer, 0),
    COALESCE(jsonb_array_length(_details->'laps'), 0)]
$$;
REVOKE ALL ON FUNCTION public.garmin_details_size(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.garmin_details_size(jsonb) TO service_role;

-- Troca só por um registro mais completo. Tão completo quanto, mas diferente: fica o
-- gravado e a diferença é registrada.
CREATE FUNCTION public.garmin_receive_run_details(_user uuid, _started_at timestamptz, _details jsonb)
RETURNS text
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  _old jsonb;
  _more boolean;
  _less boolean;
BEGIN
  -- Na mesma ordem de garmin_receive_activity: os dois avisos chegam quase juntos.
  PERFORM 1 FROM public.garmin_consents
   WHERE user_id = _user AND purpose = 'activities' AND revoked_at IS NULL FOR UPDATE;
  PERFORM 1 FROM public.garmin_consents
   WHERE user_id = _user AND purpose = 'activity_details' AND revoked_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_allowed'; END IF;
  SELECT details INTO _old FROM public.garmin_run_details
   WHERE user_id = _user AND started_at = _started_at;
  IF NOT FOUND THEN
    INSERT INTO public.garmin_run_details (user_id, started_at, details)
    VALUES (_user, _started_at, _details);
    RETURN 'saved';
  END IF;
  IF _old = _details THEN RETURN 'duplicate'; END IF;
  SELECT bool_or(n > o), bool_or(n < o) INTO _more, _less
    FROM unnest(public.garmin_details_size(_details), public.garmin_details_size(_old)) AS t(n, o);
  IF _more AND NOT _less THEN
    UPDATE public.garmin_run_details SET details = _details, received_at = now()
     WHERE user_id = _user AND started_at = _started_at;
    RETURN 'updated';
  END IF;
  IF _less AND NOT _more THEN RETURN 'stale'; END IF;
  INSERT INTO public.garmin_activity_issues (user_id, summary_id, kind)
  SELECT user_id, summary_id, 'details' FROM public.garmin_activities
   WHERE user_id = _user AND started_at = _started_at
  ON CONFLICT DO NOTHING;
  RETURN 'conflict';
END $$;
REVOKE ALL ON FUNCTION public.garmin_receive_run_details(uuid, timestamptz, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.garmin_receive_run_details(uuid, timestamptz, jsonb) TO service_role;

-- ── 5. Vínculos ─────────────────────────────────────────────────────────────
-- Igual à anterior, mais uma regra: a escolha de uma pessoa vence o vínculo automático
-- que outra corrida tinha com o mesmo treino. Entre duas escolhas, vale a primeira.
CREATE OR REPLACE FUNCTION public.garmin_link_run(
  _user uuid, _summary_id text, _ref text, _planned jsonb, _by uuid, _manual boolean)
RETURNS boolean
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF _manual THEN
    DELETE FROM public.garmin_run_links
     WHERE user_id = _user AND workout_ref = _ref AND summary_id <> _summary_id AND NOT is_manual;
  END IF;
  INSERT INTO public.garmin_run_links (user_id, summary_id, workout_ref, planned, is_manual, linked_by)
  VALUES (_user, _summary_id, _ref, _planned, _manual, _by) ON CONFLICT DO NOTHING;
  IF FOUND THEN RETURN true; END IF;
  IF NOT _manual THEN RETURN false; END IF;
  UPDATE public.garmin_run_links
     SET workout_ref = _ref, planned = _planned, is_manual = true, linked_by = _by, linked_at = now()
   WHERE user_id = _user AND summary_id = _summary_id;
  RETURN FOUND;
EXCEPTION WHEN unique_violation OR foreign_key_violation THEN RETURN false;
END $$;

-- ── 6. Lista do treinador ───────────────────────────────────────────────────
-- Igual à anterior, só com as corridas que contam.
CREATE OR REPLACE FUNCTION public.garmin_recent_runs(_viewer uuid, _since date)
RETURNS TABLE (athlete_id uuid, student_id uuid, full_name text, plan_type text, summary_id text,
  local_date date, duration_seconds integer, distance_meters numeric, avg_heart_rate smallint,
  is_manual boolean, device_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.user_id, s.id, s.full_name,
    (SELECT p.plan_type::text FROM public.training_plans p
      WHERE p.student_id = s.id AND p.status = 'ativa' ORDER BY p.updated_at DESC LIMIT 1),
    a.summary_id, a.local_date, a.duration_seconds, a.distance_meters, a.avg_heart_rate, a.is_manual,
    CASE WHEN a.device_name IS NOT NULL
          AND public.garmin_user_can_view(_viewer, s.user_id, 'activity_details')
         THEN a.device_name END
  FROM public.company_members m
  JOIN public.students s ON s.company_id = m.company_id AND s.user_id IS NOT NULL AND s.user_id <> _viewer
  JOIN public.garmin_connections c ON c.user_id = s.user_id AND c.status = 'connected'
  JOIN public.garmin_runs a ON a.user_id = s.user_id AND a.local_date >= _since AND a.counted
  WHERE m.user_id = _viewer AND public.garmin_user_can_view(_viewer, s.user_id, 'activities')
  ORDER BY a.started_at DESC LIMIT 200
$$;

-- ── 7. Desconectar ──────────────────────────────────────────────────────────
-- Igual à anterior, e apaga também o histórico das tentativas de envio.
CREATE OR REPLACE FUNCTION public.garmin_forget_sends() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM public.garmin_workout_sends WHERE user_id = NEW.user_id;
  DELETE FROM public.garmin_send_log WHERE user_id = NEW.user_id;
  RETURN NULL;
END $$;
