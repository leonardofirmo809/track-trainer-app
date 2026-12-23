// Converts the same workout sent through the Training API into a .FIT file, so the
// download and the direct sending never disagree.

import {
  generateFitWorkout,
  DUR_TIME, DUR_DISTANCE, DUR_REPEAT,
  TGT_OPEN, TGT_SPEED,
  INT_ACTIVE, INT_COOLDOWN, INT_INTERVAL, INT_RECOVERY, INT_WARMUP,
  type FitWorkoutStep,
} from "./garmin-fit.ts";
import type { GarminWorkout, GarminWorkoutStep } from "./garmin-workout.ts";

// ── Structural types (duck-typed to match all planilha Workout shapes) ────────

type SingleItem  = { kind: "single";    value: number; unit: "min" | "sec" | "m"; zone: string };
type Intervals   = { kind: "intervals"; reps: number;  on: SingleItem; off: SingleItem };
type TestItem    = { kind: "test";      meters: number; label: string };

export type WorkoutForFit = {
  code?:     string;
  type:      string;
  sections:  { name: string; items: (SingleItem | Intervals | TestItem)[] }[];
  note?:     string;
};

const INTENSITY = {
  ACTIVE:   INT_ACTIVE,
  WARMUP:   INT_WARMUP,
  COOLDOWN: INT_COOLDOWN,
  RECOVERY: INT_RECOVERY,
  INTERVAL: INT_INTERVAL,
} as const;

function toFitStep(step: GarminWorkoutStep): FitWorkoutStep {
  const pace = step.targetType === "PACE";
  return {
    notes:         step.description,
    durationType:  step.durationType === "TIME" ? DUR_TIME : DUR_DISTANCE,
    // Time in ms, distance in cm.
    durationValue: Math.round(step.durationValue * (step.durationType === "TIME" ? 1000 : 100)),
    targetType:    pace ? TGT_SPEED : TGT_OPEN,
    targetValue:   0, // 0 = custom range, not a zone from the watch
    targetLow:     pace ? Math.round(step.targetValueLow * 1000) : 0,
    targetHigh:    pace ? Math.round(step.targetValueHigh * 1000) : 0,
    intensity:     INTENSITY[step.intensity],
  };
}

export function garminWorkoutToFit(workout: GarminWorkout): Uint8Array<ArrayBuffer> {
  const steps: FitWorkoutStep[] = [];
  for (const step of workout.steps) {
    if (step.type === "WorkoutStep") {
      steps.push(toFitStep(step));
      continue;
    }
    // In FIT the repeat comes after its steps and points back to the first one.
    const first = steps.length;
    steps.push(...step.steps.map(toFitStep), {
      notes:         "",
      durationType:  DUR_REPEAT,
      durationValue: first,
      targetType:    TGT_OPEN,
      targetValue:   step.repeatValue,
      targetLow:     0,
      targetHigh:    0,
      intensity:     INT_ACTIVE,
    });
  }
  return generateFitWorkout({ name: workout.workoutName, steps });
}
