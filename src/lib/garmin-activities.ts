// Corridas recebidas da Garmin e a comparação com a planilha. Sem banco nem rede.
//
// Campos: "ClientActivity" em wellness-api.json (portal da Garmin). O arquivo não
// descreve o envelope do aviso; por isso a corrida é reconhecida pelos próprios
// campos, em qualquer nível, e o resto do corpo é ignorado.
import { planDateFor } from "./garmin-workout.ts";
import type { CompletedRun } from "./completed-run.ts";
import { movedDate, type PlanMove } from "./plan-moves.ts";

export type GarminRun = {
  garminUserId: string;
  summaryId: string;
  /** A atividade no Garmin Connect; nulo se não couber num número exato. */
  activityId: number | null;
  /** Atividade composta: a principal, ou o resumo da principal de que esta é parte. */
  isParent: boolean;
  parentSummaryId: string | null;
  type: string;
  startedAt: string;
  localDate: string;
  /** Fuso do relógio, em segundos; nulo quando não veio. */
  utcOffset: number | null;
  durationSeconds: number;
  distanceMeters: number | null;
  avgHeartRate: number | null;
  manual: boolean;
  /** Só gravados com o aceite de "activity_details". */
  extras: RunExtras;
};
export type RunExtras = {
  maxHeartRate: number | null;
  /** Metros por segundo. */
  maxSpeed: number | null;
  avgCadence: number | null;
  maxCadence: number | null;
  elevationGain: number | null;
  elevationLoss: number | null;
  calories: number | null;
  steps: number | null;
  device: string | null;
};

const MAX_DEPTH = 6;
const isText = (v: unknown): v is string => typeof v === "string" && v !== "";
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

// O nome da atividade fica de fora de propósito: a Garmin costuma pôr a cidade nele.
function runExtras(v: Record<string, unknown>): RunExtras {
  const read = (key: string, max: number, digits = 0) => {
    const n = v[key];
    return isNumber(n) && n >= 0 && n <= max ? Number(n.toFixed(digits)) : null;
  };
  return {
    maxHeartRate: read("maxHeartRateInBeatsPerMinute", 299) || null,
    maxSpeed: read("maxSpeedInMetersPerSecond", 20, 3) || null,
    avgCadence: read("averageRunCadenceInStepsPerMinute", 400) || null,
    maxCadence: read("maxRunCadenceInStepsPerMinute", 400) || null,
    elevationGain: read("totalElevationGainInMeters", 20_000),
    elevationLoss: read("totalElevationLossInMeters", 20_000),
    calories: read("activeKilocalories", 50_000) || null,
    steps: read("steps", 1_000_000) || null,
    device: isText(v.deviceName) ? v.deviceName.slice(0, 60) : null,
  };
}

/** `found` conta atividades de qualquer esporte; `runs` traz só as corridas. */
export function collectGarminRuns(
  value: unknown,
  depth = 0,
  out: { found: number; runs: GarminRun[] } = { found: 0, runs: [] },
) {
  if (!value || typeof value !== "object" || depth > MAX_DEPTH) return out;
  const v = value as Record<string, unknown>;
  // activityId separa as atividades dos resumos de saúde, que têm campos parecidos.
  if (
    isText(v.userId) &&
    isText(v.summaryId) &&
    v.summaryId.length <= 200 &&
    isNumber(v.activityId) &&
    isText(v.activityType) &&
    isNumber(v.startTimeInSeconds) &&
    v.startTimeInSeconds > 0 &&
    v.startTimeInSeconds < 4_000_000_000 &&
    isNumber(v.durationInSeconds) &&
    v.durationInSeconds >= 0
  ) {
    out.found++;
    const offset =
      isNumber(v.startTimeOffsetInSeconds) && Math.abs(v.startTimeOffsetInSeconds) <= 86_400
        ? v.startTimeOffsetInSeconds
        : null;
    if (/RUN/i.test(v.activityType))
      out.runs.push({
        garminUserId: v.userId,
        summaryId: v.summaryId,
        activityId: Number.isSafeInteger(v.activityId) ? v.activityId : null,
        isParent: v.isParent === true,
        parentSummaryId:
          isText(v.parentSummaryId) &&
          v.parentSummaryId.length <= 200 &&
          v.parentSummaryId !== v.summaryId
            ? v.parentSummaryId
            : null,
        type: v.activityType.slice(0, 60),
        startedAt: new Date(v.startTimeInSeconds * 1000).toISOString(),
        localDate: new Date((v.startTimeInSeconds + (offset ?? 0)) * 1000)
          .toISOString()
          .slice(0, 10),
        utcOffset: offset,
        durationSeconds: Math.round(v.durationInSeconds),
        distanceMeters:
          isNumber(v.distanceInMeters) && v.distanceInMeters >= 0 ? v.distanceInMeters : null,
        avgHeartRate:
          isNumber(v.averageHeartRateInBeatsPerMinute) &&
          v.averageHeartRateInBeatsPerMinute >= 1 &&
          v.averageHeartRateInBeatsPerMinute < 300
            ? Math.round(v.averageHeartRateInBeatsPerMinute)
            : null,
        manual: v.manual === true,
        extras: runExtras(v),
      });
    return out;
  }
  for (const child of Object.values(v)) collectGarminRuns(child, depth + 1, out);
  return out;
}

export type PlannedRun = {
  type: string;
  minutes: number | null;
  meters: number | null;
  /** Data original de um treino adiantado. */
  from?: string;
};
export type RunDay = { date: string; planned: PlannedRun | null; runs: CompletedRun[] };

/**
 * Junta planilha e corridas pela data, da mais recente para a mais antiga. O
 * previsto vai só até o começo do ciclo atual: antes dele a planilha era outra.
 */
export function runDays(
  weeks: {
    weekNum: number;
    sessions: {
      dayCode: string;
      workoutType: string;
      workout?: { code?: string };
      planned?: { minutes: number | null; meters: number | null } | null;
    }[];
  }[],
  runs: CompletedRun[],
  planStart: string | null,
  today: string,
  moves: PlanMove[] = [],
): RunDay[] {
  const days = new Map<string, RunDay>();
  const dayOf = (date: string) => {
    const day = days.get(date) ?? { date, planned: null, runs: [] };
    days.set(date, day);
    return day;
  };
  if (planStart) {
    const firstDay =
      planStart.length === 10
        ? planStart
        : new Date(planStart).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
    for (const w of weeks)
      for (const s of w.sessions) {
        const from = planDateFor({ weekNum: w.weekNum, dayCode: s.dayCode }, planStart, today);
        const date = movedDate(moves, from, s.workout?.code);
        if (date <= today && from >= firstDay)
          dayOf(date).planned = {
            type: s.workoutType,
            minutes: s.planned?.minutes ?? null,
            meters: s.planned?.meters ?? null,
            ...(from === date ? {} : { from }),
          };
      }
  }
  for (const run of runs) dayOf(run.date).runs.push(run);
  return [...days.values()].sort((a, b) => b.date.localeCompare(a.date));
}

// ── Textos ────────────────────────────────────────────────────────────────────

export const runKm = (meters: number) =>
  `${(meters / 1000).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} km`;

export const runDateLabel = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString("pt-BR", {
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    timeZone: "UTC",
  });

/** Crédito exigido pela Garmin: "Garmin [modelo]", ou só "Garmin" sem o modelo. */
export const garminDevice = (device: string | null | undefined) =>
  !device ? "Garmin" : /^garmin\b/i.test(device) ? device : `Garmin ${device}`;

/** Um crédito para vários dados: cada modelo uma vez. */
export function garminCredit(devices: (string | null | undefined)[]): string {
  const models = [...new Set(devices.filter(Boolean).map(garminDevice))];
  return models.length ? models.join(", ") : "Garmin";
}

const TYPE_LABEL: Record<string, string> = {
  TREADMILL_RUNNING: "Esteira",
  INDOOR_RUNNING: "Corrida indoor",
  TRAIL_RUNNING: "Trilha",
  TRACK_RUNNING: "Pista",
  STREET_RUNNING: "Rua",
  VIRTUAL_RUN: "Corrida virtual",
  ULTRA_RUN: "Ultra",
};
export const runTypeLabel = (type: string) => TYPE_LABEL[type.toUpperCase()] ?? "Corrida";
/** Hora no fuso do relógio; nas corridas antigas, sem o fuso, a de Brasília. */
export const runTimeLabel = (startedAt: string, utcOffset?: number | null) =>
  utcOffset === null || utcOffset === undefined
    ? new Date(startedAt).toLocaleTimeString("pt-BR", {
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "America/Sao_Paulo",
      })
    : new Date(Date.parse(startedAt) + utcOffset * 1000).toISOString().slice(11, 16);

export function runText(
  run: Pick<CompletedRun, "durationSeconds" | "distanceMeters" | "avgHeartRate" | "manual">,
): string {
  const pace = () => {
    const total = Math.round(run.durationSeconds / (run.distanceMeters! / 1000));
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}/km`;
  };
  return [
    `${Math.round(run.durationSeconds / 60)} min`,
    run.distanceMeters ? runKm(run.distanceMeters) : null,
    run.distanceMeters && run.distanceMeters >= 100 ? pace() : null,
    run.avgHeartRate ? `${run.avgHeartRate} bpm` : null,
    run.manual ? "digitada à mão" : null,
  ]
    .filter(Boolean)
    .join(" · ");
}
