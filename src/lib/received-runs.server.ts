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
  const [connection, activities, links] = await Promise.all([
    db.from("garmin_connections").select("connected_at").eq("user_id", athleteId).single(),
    db
      .from("garmin_activities")
      .select(
        "summary_id, activity_type, started_at, utc_offset_seconds, local_date, duration_seconds, distance_meters, avg_heart_rate, is_manual, device_name",
      )
      .eq("user_id", athleteId)
      .eq("counted", true)
      .gte("local_date", from)
      .lte("local_date", to)
      .order("started_at"),
    db
      .from("garmin_run_links")
      .select("summary_id, workout_ref, planned, is_manual, garmin_activities!inner(local_date)")
      .eq("user_id", athleteId)
      .gte("garmin_activities.local_date", from)
      .lte("garmin_activities.local_date", to),
  ]);
  if (connection.error || activities.error || links.error)
    throw fail("Erro ao carregar as corridas.");
  return {
    since: new Date(connection.data.connected_at).toLocaleDateString("en-CA", {
      timeZone: "America/Sao_Paulo",
    }),
    links: links.data.map(
      (l): SavedLink => ({
        runId: l.summary_id,
        ref: l.workout_ref,
        planned: l.planned as LinkSnapshot | null,
        manual: l.is_manual,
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

/** false = o treino já é de outra corrida, ou a corrida foi apagada. */
export async function saveRunLink(input: {
  athleteId: string;
  runId: string;
  item: Prescribed | null;
  /** Nulo = automático, que nunca troca um vínculo existente. */
  by: string | null;
}): Promise<boolean> {
  const { item } = input;
  const planned: LinkSnapshot | null = item && {
    date: item.date,
    name: item.name.slice(0, 120),
    minutes: item.minutes,
    meters: item.meters,
    measure: item.measure,
  };
  const { data, error } = await db.rpc("garmin_link_run", {
    _user: input.athleteId,
    _summary_id: input.runId,
    _ref: item?.ref ?? null,
    _planned: planned,
    _by: input.by,
    _manual: input.by !== null,
  });
  if (error) throw fail("Não foi possível ligar a corrida ao treino.");
  return data === true;
}
