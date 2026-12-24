// Detalhes de uma corrida: voltas e curvas, resumidos do aviso "Activity Details".
// Sem banco nem rede. Latitude e longitude vêm no aviso e nunca são lidas aqui.
//
// Campos: "ClientActivityDetail" e "Sample" em wellness-api.json. A volta só traz o
// instante em que começa; os números dela são calculados das amostras.

export const CURVES = ["heartRate", "speed", "elevation", "cadence", "power"] as const;
export type Curve = (typeof CURVES)[number];
export type RunLap = {
  seconds: number;
  meters: number | null;
  avgHeartRate: number | null;
  avgCadence: number | null;
};
export type RunDetails = {
  /** Segundos entre dois pontos das curvas. */
  step: number;
  curves: Partial<Record<Curve, (number | null)[]>>;
  laps: RunLap[];
  /** Parciais por quilômetro; a última pode ser menor. Ausente nas gravadas antes. */
  splits?: RunLap[];
  /** Tempo em movimento, quando o relógio informa. */
  movingSeconds?: number | null;
};
export type ReceivedRunDetails = { garminUserId: string; startedAt: string; details: RunDetails };

const FIELD: Record<Curve, string> = {
  heartRate: "heartRate",
  speed: "speedMetersPerSecond",
  elevation: "elevationInMeters",
  cadence: "stepsPerMinute",
  power: "powerInWatts",
};
const DECIMALS: Record<Curve, number> = {
  heartRate: 0,
  speed: 2,
  elevation: 1,
  cadence: 0,
  power: 0,
};
const MAX_POINTS = 720;
const MIN_STEP = 5;
/** O relógio pode gravar de vez em quando: até aqui, vale o último valor. */
const MAX_GAP_SECONDS = 30;
const MAX_SECONDS = 48 * 3600;
const MAX_LAPS = 200;

type Raw = Record<string, unknown>;
const isObject = (v: unknown): v is Raw => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const round = (v: number, digits: number) => Number(v.toFixed(digits));
const mean = (list: number[]) =>
  list.length ? list.reduce((a, b) => a + b, 0) / list.length : null;
const readCurve = (sample: Raw, curve: Curve) => {
  const v = num(sample[FIELD[curve]]);
  // Zero de batimento é sensor sem leitura.
  return v === null || (curve !== "elevation" && v < 0) || (curve === "heartRate" && v === 0)
    ? null
    : v;
};

/** Distância e cronômetro vêm acumulados; o instante de cada km é interpolado. */
function kmSplits(samples: { raw: Raw; t: number }[]): RunLap[] {
  const splits: RunLap[] = [];
  let from = { meters: 0, seconds: 0 };
  let last = from;
  let heart: number[] = [];
  let cadence: number[] = [];
  const close = (at: typeof from) => {
    const average = (list: number[]) => {
      const v = mean(list);
      return v === null ? null : Math.round(v);
    };
    splits.push({
      seconds: Math.round(at.seconds - from.seconds),
      meters: round(at.meters - from.meters, 1),
      avgHeartRate: average(heart),
      avgCadence: average(cadence),
    });
    from = at;
    heart = [];
    cadence = [];
  };
  for (const { raw, t } of samples) {
    const meters = num(raw.totalDistanceInMeters);
    if (meters === null || meters < last.meters) continue;
    const now = { meters, seconds: num(raw.timerDurationInSeconds) ?? t };
    while (now.meters >= from.meters + 1000 && splits.length < MAX_LAPS) {
      const target = from.meters + 1000;
      const part = (target - last.meters) / (now.meters - last.meters);
      close({ meters: target, seconds: last.seconds + part * (now.seconds - last.seconds) });
    }
    const hr = readCurve(raw, "heartRate");
    const steps = readCurve(raw, "cadence");
    if (hr !== null) heart.push(hr);
    if (steps !== null) cadence.push(steps);
    last = now;
  }
  // Sobra muito curta não é uma parcial.
  if (last.meters - from.meters >= 50 && splits.length < MAX_LAPS) close(last);
  return splits;
}

function summarize(start: number, rawSamples: unknown[], rawLaps: unknown): RunDetails | null {
  const samples = rawSamples
    .filter(isObject)
    .map((raw) => ({ raw, t: (num(raw.startTimeInSeconds) ?? -1) - start }))
    .filter((s) => s.t >= 0 && s.t <= MAX_SECONDS)
    .sort((a, b) => a.t - b.t);
  if (samples.length < 2) return null;
  const end = samples[samples.length - 1].t;
  const step = Math.max(MIN_STEP, Math.ceil((end + 1) / MAX_POINTS));
  const points = Math.floor(end / step) + 1;

  const curves: RunDetails["curves"] = {};
  for (const curve of CURVES) {
    const sum = new Array<number>(points).fill(0);
    const count = new Array<number>(points).fill(0);
    let any = false;
    for (const s of samples) {
      const v = readCurve(s.raw, curve);
      if (v === null) continue;
      const i = Math.floor(s.t / step);
      sum[i] += v;
      count[i]++;
      if (v !== 0) any = true;
    }
    if (!any) continue; // relógio sem esse sensor
    const list: (number | null)[] = [];
    let last = -Infinity;
    for (let i = 0; i < points; i++) {
      if (count[i]) {
        list.push(round(sum[i] / count[i], DECIMALS[curve]));
        last = i;
      } else list.push((i - last) * step <= MAX_GAP_SECONDS ? list[i - 1] : null);
    }
    curves[curve] = list;
  }

  const starts = [
    ...new Set(
      (Array.isArray(rawLaps) ? rawLaps : [])
        .filter(isObject)
        .map((l) => (num(l.startTimeInSeconds) ?? -1) - start)
        .filter((t) => t >= 0 && t < end),
    ),
  ]
    .sort((a, b) => a - b)
    .slice(0, MAX_LAPS);
  if (starts.length && starts[0] > 0) starts.unshift(0);
  // Último valor acumulado até o instante; o cronômetro desconta as pausas.
  const upTo = (t: number, field: string) => {
    let value: number | null = null;
    for (const s of samples) {
      if (s.t > t) break;
      value = num(s.raw[field]) ?? value;
    }
    return value;
  };
  const laps = starts.map((from, i): RunLap => {
    const to = starts[i + 1] ?? end;
    const between = (field: string) => {
      const b = upTo(to, field);
      return b === null ? null : Math.max(0, b - (from === 0 ? 0 : (upTo(from, field) ?? 0)));
    };
    const average = (curve: Curve) => {
      const v = mean(
        samples
          .filter((s) => s.t >= from && (s.t < to || i === starts.length - 1))
          .map((s) => readCurve(s.raw, curve))
          .filter((x): x is number => x !== null),
      );
      return v === null ? null : Math.round(v);
    };
    const meters = between("totalDistanceInMeters");
    return {
      seconds: Math.round(between("timerDurationInSeconds") || to - from),
      meters: meters === null ? null : round(meters, 1),
      avgHeartRate: average("heartRate"),
      avgCadence: average("cadence"),
    };
  });
  const moving = samples.map((s) => num(s.raw.movingDurationInSeconds) ?? 0);
  return {
    step,
    curves,
    laps,
    splits: kmSplits(samples),
    movingSeconds: Math.round(moving.reduce((a, b) => Math.max(a, b), 0)) || null,
  };
}

/** `found` conta detalhes de qualquer esporte; `details` traz só os das corridas. */
export function collectGarminRunDetails(
  value: unknown,
  depth = 0,
  out: { found: number; details: ReceivedRunDetails[] } = { found: 0, details: [] },
) {
  if (!value || typeof value !== "object" || depth > 4) return out;
  const v = value as Raw;
  // A especificação não obriga "samples": sem amostras é um detalhe válido, só não há o que guardar.
  if (
    typeof v.userId === "string" &&
    v.userId &&
    (Array.isArray(v.samples) || isObject(v.summary))
  ) {
    out.found++;
    const summary = isObject(v.summary) ? v.summary : {};
    const samples = Array.isArray(v.samples) ? v.samples : [];
    const start = num(summary.startTimeInSeconds);
    if (
      typeof summary.activityType === "string" &&
      /RUN/i.test(summary.activityType) &&
      start !== null &&
      start > 0 &&
      start < 4_000_000_000
    ) {
      const details = summarize(start, samples, v.laps);
      if (details)
        out.details.push({
          garminUserId: v.userId,
          startedAt: new Date(start * 1000).toISOString(),
          details,
        });
    }
    return out;
  }
  for (const child of Object.values(v)) collectGarminRunDetails(child, depth + 1, out);
  return out;
}

// ── Leitura ───────────────────────────────────────────────────────────────────

/** Abaixo disto a pessoa está parada: não é ritmo. */
const STOPPED = 0.5;
export const paceSeconds = (speed: number | null) =>
  speed === null || speed < STOPPED ? null : 1000 / speed;

export type PaceZone = { id: string; paceSlowSec: number | null; paceFastSec: number | null };

/** Segundos em cada zona de ritmo da avaliação, da mais leve à mais forte. */
export function timeInZones(details: RunDetails, zones: PaceZone[]) {
  const ordered = [...zones].sort((a, b) => a.id.localeCompare(b.id));
  const seconds = new Map(ordered.map((z) => [z.id, 0]));
  for (const speed of details.curves.speed ?? []) {
    const pace = paceSeconds(speed);
    if (pace === null) continue;
    // Mais lento que a Z1 conta como Z1.
    const zone =
      ordered.filter((z) => z.paceSlowSec !== null && pace <= z.paceSlowSec).pop() ?? ordered[0];
    if (zone) seconds.set(zone.id, seconds.get(zone.id)! + details.step);
  }
  const total = [...seconds.values()].reduce((a, b) => a + b, 0);
  return total === 0
    ? []
    : ordered.map((z) => ({
        id: z.id,
        seconds: seconds.get(z.id)!,
        percent: Math.round((seconds.get(z.id)! / total) * 100),
      }));
}
