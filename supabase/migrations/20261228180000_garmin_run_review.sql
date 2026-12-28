-- Revisão das corridas: quem decidiu o quê, e como desfazer. Só cria objetos garmin_*;
-- nada recebido da Garmin é alterado. Depende de 20261228150000.

-- ── 1. Histórico ────────────────────────────────────────────────────────────
-- Some com a corrida: retirar o consentimento ou desconectar apaga tudo.
CREATE TABLE public.garmin_run_decisions (
  id         bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    uuid        NOT NULL,
  summary_id text        NOT NULL,
  other_id   text,
  -- versions = duas versões da corrida; overlap = duas corridas no mesmo horário;
  -- link = de qual treino é; run = a corrida em si.
  kind       text        NOT NULL CHECK (kind IN ('versions', 'overlap', 'link', 'run')),
  decision   text        NOT NULL CHECK (decision IN
               ('version', 'keep_one', 'keep_both', 'discard', 'link', 'later')),
  -- Corridas que a decisão tocou, e como estavam antes (vínculo e escolha), para desfazer.
  runs       text[]      NOT NULL,
  before     jsonb       NOT NULL,
  -- Nome e data do treino ligado; nulo em "nenhum treino".
  planned    jsonb,
  decided_by uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  decided_at timestamptz NOT NULL DEFAULT now(),
  undone_by  uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  undone_at  timestamptz,
  FOREIGN KEY (user_id, summary_id)
    REFERENCES public.garmin_activities (user_id, summary_id) ON DELETE CASCADE
);
CREATE INDEX garmin_run_decisions_run ON public.garmin_run_decisions (user_id, summary_id, id DESC);
CREATE INDEX garmin_run_decisions_decided_by ON public.garmin_run_decisions (decided_by);
CREATE INDEX garmin_run_decisions_undone_by ON public.garmin_run_decisions (undone_by);
ALTER TABLE public.garmin_run_decisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.garmin_run_decisions FROM PUBLIC, anon, authenticated, service_role;
-- Sem DELETE: o histórico só some com a corrida.
GRANT SELECT, INSERT, UPDATE ON public.garmin_run_decisions TO service_role;

ALTER TABLE public.garmin_activity_issues
  ADD COLUMN decision_id bigint REFERENCES public.garmin_run_decisions(id) ON DELETE SET NULL;
CREATE INDEX garmin_activity_issues_decision ON public.garmin_activity_issues (decision_id);

-- ── 2. Decidir ──────────────────────────────────────────────────────────────
-- Devolve {"result": ok | already | unavailable | not_allowed, "id"}.
-- _issue: na escolha de versão, a escolhida; nulo = a que está gravada.
CREATE FUNCTION public.garmin_decide_run(
  _user uuid, _by uuid, _kind text, _decision text, _run text, _other text DEFAULT NULL,
  _issue bigint DEFAULT NULL, _ref text DEFAULT NULL, _planned jsonb DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  _runs text[];
  _before jsonb;
  _issues bigint[];
  _version jsonb;
  _id bigint;
BEGIN
  -- A mesma trava de quem recebe os avisos.
  PERFORM 1 FROM public.garmin_consents
   WHERE user_id = _user AND purpose = 'activities' AND revoked_at IS NULL FOR UPDATE;
  IF NOT FOUND OR NOT public.garmin_user_can_view(_by, _user, 'activities') THEN
    RETURN '{"result": "not_allowed"}';
  END IF;
  IF (_kind, _decision) NOT IN (('versions', 'version'), ('versions', 'later'),
       ('overlap', 'keep_one'), ('overlap', 'keep_both'), ('overlap', 'later'),
       ('link', 'link'), ('link', 'later'), ('run', 'discard'))
     OR (_kind = 'overlap') <> (_other IS NOT NULL) OR _other = _run THEN
    RAISE EXCEPTION 'decisão inválida';
  END IF;
  IF _kind IN ('versions', 'overlap') THEN
    SELECT array_agg(id) INTO _issues FROM public.garmin_activity_issues
     WHERE user_id = _user AND state <> 'resolved'
       AND CASE WHEN _kind = 'versions' THEN kind = 'conflict' AND summary_id = _run
           ELSE kind = 'overlap' AND (summary_id, other_summary_id) IN ((_run, _other), (_other, _run)) END;
    -- Outra pessoa resolveu enquanto isso.
    IF _issues IS NULL THEN RETURN '{"result": "already"}'; END IF;
  END IF;
  IF (SELECT count(*) FROM public.garmin_runs
       WHERE user_id = _user AND summary_id IN (_run, _other) AND counted)
     <> (CASE WHEN _other IS NULL THEN 1 ELSE 2 END) THEN
    RETURN '{"result": "unavailable"}';
  END IF;

  -- Quem já tem o treino também é tocado: pode perder o vínculo automático.
  _runs := array_remove(ARRAY[_run, _other], NULL) || ARRAY(
    SELECT summary_id FROM public.garmin_run_links
     WHERE user_id = _user AND _decision = 'link' AND workout_ref = _ref AND summary_id <> _run);
  SELECT jsonb_object_agg(r, jsonb_build_object(
    'link', (SELECT to_jsonb(l) FROM public.garmin_run_links l WHERE l.user_id = _user AND l.summary_id = r),
    'choice', (SELECT to_jsonb(c) FROM public.garmin_run_choices c WHERE c.user_id = _user AND c.summary_id = r)))
    INTO _before FROM unnest(_runs) r;

  IF _decision = 'version' THEN
    IF _issue IS NULL THEN
      SELECT to_jsonb(a) - ARRAY['user_id', 'summary_id', 'received_at', 'activity_id', 'is_parent',
          'parent_summary_id', 'counted', 'max_heart_rate', 'max_speed', 'avg_cadence', 'max_cadence',
          'elevation_gain', 'elevation_loss', 'calories', 'steps', 'device_name'] INTO _version
        FROM public.garmin_activities a WHERE user_id = _user AND summary_id = _run;
    ELSE
      SELECT data INTO _version FROM public.garmin_activity_issues
       WHERE id = _issue AND id = ANY (_issues);
    END IF;
    IF _version IS NULL THEN RETURN '{"result": "unavailable"}'; END IF;
    -- Fixada mesmo quando é a gravada: uma edição que chegue depois não a troca sozinha.
    INSERT INTO public.garmin_run_choices (user_id, summary_id, version) VALUES (_user, _run, _version)
    ON CONFLICT (user_id, summary_id) DO UPDATE SET version = EXCLUDED.version;
  ELSIF _decision IN ('keep_one', 'discard') THEN
    IF _decision = 'keep_one' THEN
      -- O treino que alguém ligou à corrida descartada passa para a que vale. O vínculo
      -- automático não: sem dúvida no dia, ele se refaz.
      UPDATE public.garmin_run_links l SET summary_id = _run
       WHERE user_id = _user AND summary_id = _other AND is_manual AND workout_ref IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM public.garmin_run_links x
                          WHERE x.user_id = _user AND x.summary_id = _run);
    END IF;
    DELETE FROM public.garmin_run_links
     WHERE user_id = _user AND summary_id = COALESCE(_other, _run);
    INSERT INTO public.garmin_run_choices (user_id, summary_id, discarded)
    VALUES (_user, COALESCE(_other, _run), true)
    ON CONFLICT (user_id, summary_id) DO UPDATE SET discarded = true;
  ELSIF _decision = 'link' THEN
    IF NOT public.garmin_link_run(_user, _run, _ref, _planned, _by, true) THEN
      RETURN '{"result": "unavailable"}';
    END IF;
  END IF;

  INSERT INTO public.garmin_run_decisions
    (user_id, summary_id, other_id, kind, decision, runs, before, planned, decided_by)
  VALUES (_user, _run, _other, _kind, _decision, _runs, _before,
    CASE WHEN _ref IS NOT NULL THEN jsonb_build_object('name', _planned->'name', 'date', _planned->'date') END, _by)
  RETURNING id INTO _id;
  UPDATE public.garmin_activity_issues
     SET decision_id = _id, state = CASE WHEN _decision = 'later' THEN 'later' ELSE 'resolved' END
   WHERE id = ANY (_issues);
  RETURN jsonb_build_object('result', 'ok', 'id', _id);
END $$;

-- ── 3. Desfazer ─────────────────────────────────────────────────────────────
-- Volta vínculos e escolhas ao que eram. {"result": ok | already | changed | not_allowed,
-- "partial"}: changed = há decisão mais nova sobre a mesma corrida; partial = o treino
-- já é de outra corrida e o vínculo antigo não voltou.
CREATE FUNCTION public.garmin_undo_decision(_user uuid, _by uuid, _id bigint) RETURNS jsonb
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  _d public.garmin_run_decisions;
  _r record;
  _link public.garmin_run_links;
  _choice public.garmin_run_choices;
  _partial boolean := false;
BEGIN
  PERFORM 1 FROM public.garmin_consents
   WHERE user_id = _user AND purpose = 'activities' AND revoked_at IS NULL FOR UPDATE;
  IF NOT FOUND OR NOT public.garmin_user_can_view(_by, _user, 'activities') THEN
    RETURN '{"result": "not_allowed"}';
  END IF;
  SELECT * INTO _d FROM public.garmin_run_decisions
   WHERE id = _id AND user_id = _user AND undone_at IS NULL;
  IF NOT FOUND THEN RETURN '{"result": "already"}'; END IF;
  IF _d.decision <> 'later' AND EXISTS (SELECT 1 FROM public.garmin_run_decisions x
      WHERE x.user_id = _user AND x.id > _id AND x.undone_at IS NULL
        AND x.decision NOT IN ('later', 'keep_both') AND x.runs && _d.runs) THEN
    RETURN '{"result": "changed"}';
  END IF;

  IF _d.decision NOT IN ('later', 'keep_both') THEN
    DELETE FROM public.garmin_run_links WHERE user_id = _user AND summary_id = ANY (_d.runs);
    DELETE FROM public.garmin_run_choices WHERE user_id = _user AND summary_id = ANY (_d.runs);
    FOR _r IN SELECT value AS state FROM jsonb_each(_d.before) LOOP
      IF jsonb_typeof(_r.state->'choice') = 'object' THEN
        _choice := jsonb_populate_record(NULL::public.garmin_run_choices, _r.state->'choice');
        INSERT INTO public.garmin_run_choices SELECT _choice.*;
      END IF;
      IF jsonb_typeof(_r.state->'link') = 'object' THEN
        _link := jsonb_populate_record(NULL::public.garmin_run_links, _r.state->'link');
        IF _link.is_manual THEN
          DELETE FROM public.garmin_run_links
           WHERE user_id = _user AND workout_ref = _link.workout_ref AND NOT is_manual;
        END IF;
        INSERT INTO public.garmin_run_links SELECT _link.* ON CONFLICT DO NOTHING;
        IF NOT FOUND THEN _partial := true; END IF;
      END IF;
    END LOOP;
  END IF;
  UPDATE public.garmin_activity_issues SET state = 'open', decision_id = NULL WHERE decision_id = _id;
  UPDATE public.garmin_run_decisions SET undone_by = _by, undone_at = now() WHERE id = _id;
  RETURN jsonb_build_object('result', 'ok', 'partial', _partial);
END $$;

-- ── 4. Listar ───────────────────────────────────────────────────────────────
-- Horário, tipo e aparelho só para o atleta ou com o aceite dos detalhes (_full).
CREATE FUNCTION public.garmin_run_card(_user uuid, _run text, _full boolean) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT jsonb_build_object('id', r.summary_id, 'date', r.local_date, 'durationSeconds', r.duration_seconds,
      'distanceMeters', r.distance_meters, 'avgHeartRate', r.avg_heart_rate, 'manual', r.is_manual,
      'planned', r.planned->>'name')
    || CASE WHEN _full THEN jsonb_build_object('startedAt', r.started_at, 'utcOffset', r.utc_offset_seconds,
      'type', r.activity_type, 'device', r.device_name) ELSE '{}' END
  FROM public.garmin_runs r WHERE r.user_id = _user AND r.summary_id = _run
$$;

-- {issues, decisions, unlinked}. _student nulo = os atletas da assessoria de _viewer.
-- unlinked: atletas com corrida sem vínculo, em que pode haver dúvida sobre o treino.
CREATE FUNCTION public.garmin_review(_viewer uuid, _student uuid, _since date, _unlinked_since date)
RETURNS jsonb
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH athletes AS MATERIALIZED (
    SELECT s.id AS student_id, s.user_id, s.full_name, s.company_id, s.coach_id,
      public.garmin_user_can_view(_viewer, s.user_id, 'activity_details') AS full_view
    FROM public.students s
    JOIN public.garmin_connections c ON c.user_id = s.user_id AND c.status = 'connected'
    WHERE CASE WHEN _student IS NOT NULL THEN s.id = _student
          ELSE s.user_id <> _viewer AND s.company_id IN
            (SELECT m.company_id FROM public.company_members m WHERE m.user_id = _viewer) END
      AND public.garmin_user_can_view(_viewer, s.user_id, 'activities')
  ), versions AS (
    SELECT t.student_id, t.user_id, t.full_name, t.full_view, i.summary_id,
      CASE WHEN bool_and(i.state = 'later') THEN 'later' ELSE 'open' END AS state,
      jsonb_agg(jsonb_build_object('id', i.id, 'receivedAt', i.created_at, 'data', i.data)
        ORDER BY i.id) AS list
    FROM athletes t
    JOIN public.garmin_activity_issues i ON i.user_id = t.user_id AND i.kind = 'conflict' AND i.state <> 'resolved'
    JOIN public.garmin_runs r ON r.user_id = i.user_id AND r.summary_id = i.summary_id AND r.counted
    WHERE r.local_date >= _since
    GROUP BY 1, 2, 3, 4, 5
  ), issues AS (
    SELECT jsonb_build_object('kind', 'versions', 'studentId', v.student_id, 'athleteId', v.user_id,
      'studentName', v.full_name, 'state', v.state, 'run', public.garmin_run_card(v.user_id, v.summary_id, v.full_view),
      'versions', jsonb_build_array(jsonb_build_object('id', NULL, 'receivedAt', a.received_at,
        'data', jsonb_build_object('started_at', a.started_at, 'local_date', a.local_date,
          'duration_seconds', a.duration_seconds, 'distance_meters', a.distance_meters,
          'avg_heart_rate', a.avg_heart_rate, 'utc_offset_seconds', a.utc_offset_seconds,
          'activity_type', a.activity_type, 'is_manual', a.is_manual))) || v.list) AS item
    FROM versions v
    JOIN public.garmin_activities a ON a.user_id = v.user_id AND a.summary_id = v.summary_id
    UNION ALL
    SELECT jsonb_build_object('kind', 'overlap', 'studentId', t.student_id, 'athleteId', t.user_id,
      'studentName', t.full_name, 'state', i.state,
      'run', public.garmin_run_card(t.user_id, i.summary_id, t.full_view),
      'other', public.garmin_run_card(t.user_id, i.other_summary_id, t.full_view))
    FROM athletes t
    JOIN public.garmin_activity_issues i ON i.user_id = t.user_id AND i.kind = 'overlap' AND i.state <> 'resolved'
    JOIN public.garmin_runs a ON a.user_id = i.user_id AND a.summary_id = i.summary_id AND a.counted
    JOIN public.garmin_runs b ON b.user_id = i.user_id AND b.summary_id = i.other_summary_id AND b.counted
    WHERE a.local_date >= _since
    LIMIT 300
  ), decisions AS (
    SELECT jsonb_build_object('id', d.id, 'studentId', t.student_id, 'athleteId', t.user_id,
      'studentName', t.full_name, 'kind', d.kind, 'decision', d.decision, 'planned', d.planned,
      'at', d.decided_at, 'undoneAt', d.undone_at, 'mine', d.decided_by IS NOT DISTINCT FROM _viewer,
      -- Quem já não é da assessoria do atleta não tem o nome mostrado.
      'by', who.name, 'undoneBy', undoer.name,
      'run', public.garmin_run_card(t.user_id, d.summary_id, t.full_view),
      'other', public.garmin_run_card(t.user_id, d.other_id, t.full_view)) AS item
    FROM athletes t
    JOIN public.garmin_run_decisions d ON d.user_id = t.user_id AND d.decision <> 'later'
      AND d.decided_at >= _since
    LEFT JOIN LATERAL (SELECT p.full_name AS name FROM public.profiles p WHERE p.id = d.decided_by
      AND (p.id IN (_viewer, t.user_id, t.coach_id) OR EXISTS (SELECT 1 FROM public.company_members m
        WHERE m.user_id = p.id AND m.company_id = t.company_id))) who ON true
    LEFT JOIN LATERAL (SELECT p.full_name AS name FROM public.profiles p WHERE p.id = d.undone_by
      AND (p.id IN (_viewer, t.user_id, t.coach_id) OR EXISTS (SELECT 1 FROM public.company_members m
        WHERE m.user_id = p.id AND m.company_id = t.company_id))) undoer ON true
    ORDER BY d.id DESC LIMIT 200
  ), unlinked AS (
    SELECT t.student_id, t.user_id, max(r.local_date) AS last FROM athletes t
    JOIN public.garmin_runs r ON r.user_id = t.user_id AND r.counted AND NOT r.linked
     AND r.local_date >= _unlinked_since
    WHERE EXISTS (SELECT 1 FROM public.training_plans p WHERE p.student_id = t.student_id AND p.status = 'ativa')
       OR EXISTS (SELECT 1 FROM public.calendar_workouts w
                   WHERE w.student_id = t.student_id AND w.workout_date = r.local_date)
    GROUP BY 1, 2
  )
  SELECT jsonb_build_object(
    'issues', COALESCE((SELECT jsonb_agg(item) FROM issues), '[]'),
    'decisions', COALESCE((SELECT jsonb_agg(item) FROM decisions), '[]'),
    'unlinked', COALESCE((SELECT jsonb_agg(jsonb_build_object('studentId', student_id, 'athleteId', user_id)
      ORDER BY last DESC, student_id) FROM unlinked), '[]'))
$$;

REVOKE ALL ON FUNCTION public.garmin_decide_run(uuid, uuid, text, text, text, text, bigint, text, jsonb),
  public.garmin_undo_decision(uuid, uuid, bigint), public.garmin_run_card(uuid, text, boolean),
  public.garmin_review(uuid, uuid, date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.garmin_decide_run(uuid, uuid, text, text, text, text, bigint, text, jsonb),
  public.garmin_undo_decision(uuid, uuid, bigint), public.garmin_run_card(uuid, text, boolean),
  public.garmin_review(uuid, uuid, date, date) TO service_role;
