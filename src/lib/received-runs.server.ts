// Corridas recebidas e o vínculo delas, no formato das regras do 8020Pace. É o único
// ponto entre essas regras e a integração Garmin: outra origem entraria por aqui.
import type { CompletedRun } from "@/lib/completed-run";
import { isGarminEnabledFor } from "@/lib/garmin-feature";
import { isGarminSyncAllowed } from "@/lib/garmin-session.server";
import { createGarminStore } from "@/lib/garmin-store.server";
import { calendarDb as db } from "@/lib/training-calendar.server";
import type { LinkSnapshot, Prescribed, SavedLink } from "@/lib/training-match";

const fail = (message: string) => new Response(message, { status: 500 });

/** As mesmas condições das outras telas: quem vê, conexão, permissão e aceite. */
export async function maySee(
  athleteId: string | null,
  viewer: string,
  purpose: "activities" | "activity_details",
): Promise<boolean> {
  if (!athleteId || !isGarminEnabledFor(athleteId, process.env.GARMIN_TEST_USER_IDS)) return false;
  const { data, error } = await db.rpc("garmin_user_can_view", {
    _viewer: viewer,
    _athlete: athleteId,
    _purpose: purpose,
  });
  if (error) throw fail("Erro ao verificar a permissão.");
  return data === true && isGarminSyncAllowed(createGarminStore(db), athleteId, purpose);
}

/** Corridas do período; nulo se não chegam ou se quem vê não pode. */
export async function receivedRuns(
  athleteId: string | null,
  viewer: string,
  from: string,
  to: string,
) {
  if (!athleteId || !(await maySee(athleteId, viewer, "activities"))) return null;
  // O texto aceito para a assessoria só cita horário e tipo nos detalhes.
  const full = athleteId === viewer || (await maySee(athleteId, viewer, "activity_details"));
  const [connection, activities] = await Promise.all([
    db.from("garmin_connections").select("connected_at").eq("user_id", athleteId).single(),
    db
      .from("garmin_runs")
      .select(
        "summary_id, activity_type, started_at, utc_offset_seconds, local_date, duration_seconds, distance_meters, avg_heart_rate, is_manual, device_name, linked, workout_ref, planned, link_manual",
      )
      .eq("user_id", athleteId)
      .eq("counted", true)
      .gte("local_date", from)
      .lte("local_date", to)
      .order("started_at"),
  ]);
  if (connection.error || activities.error) throw fail("Erro ao carregar as corridas.");
  return {
    since: new Date(connection.data.connected_at).toLocaleDateString("en-CA", {
      timeZone: "America/Sao_Paulo",
    }),
    links: activities.data
      .filter((r) => r.linked)
      .map(
        (r): SavedLink => ({
          runId: r.summary_id,
          ref: r.workout_ref,
          planned: r.planned as LinkSnapshot | null,
          manual: r.link_manual,
        }),
      ),
    runs: activities.data.map(
      (r): CompletedRun => ({
        id: r.summary_id,
        date: r.local_date,
        durationSeconds: r.duration_seconds,
        distanceMeters: r.distance_meters === null ? null : Number(r.distance_meters),
        avgHeartRate: r.avg_heart_rate,
        manual: r.is_manual,
        ...(full
          ? {
              startedAt: r.started_at,
              utcOffset: r.utc_offset_seconds,
              type: r.activity_type,
              device: r.device_name,
            }
          : {}),
      }),
    ),
  };
}

const snapshot = (item: Prescribed): LinkSnapshot => ({
  date: item.date,
  name: item.name.slice(0, 120),
  minutes: item.minutes,
  meters: item.meters,
  measure: item.measure,
});

/** Vínculo automático: nunca troca um que já existe. */
export async function saveAutomaticLink(input: {
  athleteId: string;
  runId: string;
  item: Prescribed;
}): Promise<boolean> {
  const { data, error } = await db.rpc("garmin_link_run", {
    _user: input.athleteId,
    _summary_id: input.runId,
    _ref: input.item.ref,
    _planned: snapshot(input.item),
    _by: null,
    _manual: false,
  });
  if (error) throw fail("Não foi possível ligar a corrida ao treino.");
  return data === true;
}

export type DecisionResult = "ok" | "already" | "unavailable" | "not_allowed";

/** Decisão de uma pessoa: vale na hora, fica no histórico e pode ser desfeita. */
export async function decideRun(input: {
  athleteId: string;
  by: string;
  kind: "versions" | "overlap" | "link" | "run";
  decision: "version" | "keep_one" | "keep_both" | "discard" | "link" | "later";
  runId: string;
  otherId?: string | null;
  versionId?: number | null;
  /** Só para `link`: nulo = de nenhum treino. */
  item?: Prescribed | null;
}): Promise<{ result: DecisionResult; id: number }> {
  const { data, error } = await db.rpc("garmin_decide_run", {
    _user: input.athleteId,
    _by: input.by,
    _kind: input.kind,
    _decision: input.decision,
    _run: input.runId,
    _other: input.otherId ?? null,
    _issue: input.versionId ?? null,
    _ref: input.item?.ref ?? null,
    _planned: input.item ? snapshot(input.item) : null,
  });
  if (error) throw fail("Não foi possível salvar a decisão. Tente de novo.");
  return data as { result: DecisionResult; id: number };
}

/** partial = o treino já é de outra corrida, e o vínculo antigo não voltou. */
export async function undoDecision(athleteId: string, by: string, id: number) {
  const { data, error } = await db.rpc("garmin_undo_decision", {
    _user: athleteId,
    _by: by,
    _id: id,
  });
  if (error) throw fail("Não foi possível desfazer. Tente de novo.");
  return data as { result: "ok" | "already" | "changed" | "not_allowed"; partial?: boolean };
}

/** Corridas em que a última decisão sobre o treino foi deixar para depois. */
export async function runsLeftForLater(athleteId: string): Promise<Set<string>> {
  const { data, error } = await db
    .from("garmin_run_decisions")
    .select("summary_id, decision, undone_at")
    .eq("user_id", athleteId)
    .eq("kind", "link")
    .order("id", { ascending: false })
    .limit(500);
  if (error) throw fail("Erro ao carregar as decisões.");
  const last = new Map<string, boolean>();
  for (const d of data)
    if (!last.has(d.summary_id))
      last.set(d.summary_id, d.decision === "later" && d.undone_at === null);
  return new Set([...last].filter(([, later]) => later).map(([id]) => id));
}
