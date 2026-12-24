// Previsto × realizado de uma corrida já ligada ao treino: ritmo, zonas e intensidade.
// Sem banco nem rede. O que falta fica nulo; nada é estimado do lado realizado.
import type { CompletedRun } from "./garmin-activities.ts";
import { segmentsOf, type CalendarWorkout } from "./training-calendar.ts";

/** Diferença, em pontos, entre as partes leves prevista e feita que ainda é a mesma intensidade. */
const INTENSITY_TOLERANCE = 10;

export type PaceComparison = {
  /** Segundos por km. */
  planned: number;
  done: number;
  verdict: "on" | "faster" | "slower";
};

/** Ritmo médio do treino inteiro, com aquecimento e recuperação dos dois lados. */
export function comparePace(
  planned: { minutes: number | null; meters: number | null },
  run: Pick<CompletedRun, "durationSeconds" | "distanceMeters">,
  toleranceSeconds: number,
): PaceComparison | null {
  if (!planned.minutes || !planned.meters || !run.distanceMeters || !run.durationSeconds)
    return null;
  const plannedPace = Math.round((planned.minutes * 60_000) / planned.meters);
  const donePace = Math.round((run.durationSeconds * 1000) / run.distanceMeters);
  const diff = donePace - plannedPace;
  return {
    planned: plannedPace,
    done: donePace,
    verdict: Math.abs(diff) <= toleranceSeconds ? "on" : diff < 0 ? "faster" : "slower",
  };
}

export type ZoneShare = { id: string; seconds: number; percent: number };

/**
 * Tempo previsto em cada zona. Nulo sem avaliação ou sem etapas, e também em teste ou
 * simulado, que é para correr no máximo: não há zona prevista.
 */
export function plannedZones(
  workout: CalendarWorkout | undefined,
  ftp: number,
): ZoneShare[] | null {
  if (!workout || !ftp) return null;
  if (workout.sections.some((s) => s.items.some((i) => i.kind === "test"))) return null;
  const segments = segmentsOf(workout, ftp);
  const total = segments.reduce((a, s) => a + s.seconds, 0);
  if (total === 0) return null;
  return (["Z1", "Z2", "Z3", "Z4", "Z5"] as const).map((id) => {
    const seconds = segments.filter((s) => s.zone === id).reduce((a, s) => a + s.seconds, 0);
    return { id, seconds: Math.round(seconds), percent: Math.round((seconds / total) * 100) };
  });
}

export type IntensityComparison = {
  /** % do tempo em Z1 e Z2. */
  plannedEasy: number;
  doneEasy: number;
  verdict: "on" | "harder" | "easier";
};

export function compareIntensity(
  planned: ZoneShare[] | null,
  done: ZoneShare[],
): IntensityComparison | null {
  const easy = (zones: ZoneShare[]) => {
    const total = zones.reduce((a, z) => a + z.seconds, 0);
    const part = zones.filter((z) => z.id === "Z1" || z.id === "Z2");
    return total ? Math.round((part.reduce((a, z) => a + z.seconds, 0) / total) * 100) : null;
  };
  const plannedEasy = planned && easy(planned);
  const doneEasy = easy(done);
  if (plannedEasy === null || doneEasy === null) return null;
  const diff = doneEasy - plannedEasy;
  return {
    plannedEasy,
    doneEasy,
    verdict: Math.abs(diff) <= INTENSITY_TOLERANCE ? "on" : diff < 0 ? "harder" : "easier",
  };
}
