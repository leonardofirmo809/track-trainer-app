// Converte um treino da planilha no formato "Workout" da Training API.
// Fonte: training-api-workouts.json (portal da Garmin). O que a especificação
// não define fica de fora:
//   * não mostra onde vão as etapas de um bloco de repetição, então as
//     repetições seguem abertas, uma etapa após a outra;
//   * não informa a unidade do alvo de ritmo, então o alvo é OPEN e a zona e o
//     ritmo vão no texto da etapa.
import { z } from "zod";

const zone = z.string().trim().min(1).max(10);
const single = z.object({
  kind: z.literal("single"),
  value: z.number().positive().max(100_000),
  unit: z.enum(["min", "sec", "m"]),
  zone,
});
const item = z.discriminatedUnion("kind", [
  single,
  z.object({
    kind: z.literal("intervals"),
    reps: z.number().int().min(1).max(50),
    on: single,
    off: single,
  }),
  z.object({
    kind: z.literal("test"),
    meters: z.number().positive().max(100_000),
    label: z.string().trim().max(120),
  }),
]);

export const garminWorkoutInput = z.object({
  code: z.string().trim().max(40),
  type: z.string().trim().min(1).max(60),
  sections: z
    .array(
      z.object({
        name: z.enum(["warmup", "main", "recovery", "complement"]),
        items: z.array(item).max(50),
      }),
    )
    .min(1)
    .max(20),
  /** Ritmo de cada zona em segundos por km, para o texto da etapa. */
  paces: z
    .array(
      z.object({
        zone,
        slowSec: z.number().positive().max(3600).nullable(),
        fastSec: z.number().positive().max(3600).nullable(),
      }),
    )
    .max(10),
});
export type GarminWorkoutInput = z.infer<typeof garminWorkoutInput>;

type Intensity = "ACTIVE" | "WARMUP" | "COOLDOWN" | "RECOVERY" | "INTERVAL";
export type GarminWorkoutStep = {
  type: "WorkoutStep";
  stepOrder: number;
  intensity: Intensity;
  description: string;
  durationType: "TIME" | "DISTANCE";
  durationValue: number;
  targetType: "OPEN";
};
export type GarminWorkout = {
  workoutName: string;
  sport: "RUNNING";
  steps: GarminWorkoutStep[];
};

const SECTION_INTENSITY = {
  warmup: "WARMUP",
  main: "ACTIVE",
  recovery: "COOLDOWN",
  complement: "ACTIVE",
} as const;

const MAX_STEPS = 100;

const clock = (seconds: number) => {
  const total = Math.round(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

/** Lança erro se o treino não tiver etapas ou tiver etapas demais. */
export function toGarminWorkout(input: GarminWorkoutInput): GarminWorkout {
  const steps: GarminWorkoutStep[] = [];

  const zoneText = (id: string) => {
    const pace = input.paces.find((p) => p.zone === id);
    if (pace?.fastSec && pace.slowSec)
      return `${id} (${clock(pace.fastSec)} a ${clock(pace.slowSec)}/km)`;
    if (pace?.slowSec) return `${id} (mais rápido que ${clock(pace.slowSec)}/km)`;
    if (pace?.fastSec) return `${id} (mais lento que ${clock(pace.fastSec)}/km)`;
    return id;
  };
  const push = (
    intensity: Intensity,
    description: string,
    durationType: "TIME" | "DISTANCE",
    durationValue: number,
  ) =>
    steps.push({
      type: "WorkoutStep",
      stepOrder: steps.length + 1,
      intensity,
      description,
      durationType,
      durationValue,
      targetType: "OPEN",
    });
  const pushSingle = (s: z.infer<typeof single>, intensity: Intensity, prefix = "") =>
    push(
      intensity,
      prefix + zoneText(s.zone),
      s.unit === "m" ? "DISTANCE" : "TIME",
      s.unit === "min" ? Math.round(s.value * 60) : s.value,
    );

  for (const section of input.sections)
    for (const it of section.items) {
      if (it.kind === "single") pushSingle(it, SECTION_INTENSITY[section.name]);
      else if (it.kind === "test") push("ACTIVE", it.label || "Teste", "DISTANCE", it.meters);
      else
        for (let rep = 1; rep <= it.reps; rep++) {
          pushSingle(it.on, "INTERVAL", `${rep}/${it.reps} `);
          pushSingle(it.off, "RECOVERY");
        }
    }

  if (steps.length === 0 || steps.length > MAX_STEPS)
    throw new Error("Garmin: treino sem etapas ou com etapas demais.");
  return {
    workoutName: [input.code, input.type].filter(Boolean).join(" "),
    sport: "RUNNING",
    steps,
  };
}

const DAYS = ["DOM", "SEG", "TER", "QUA", "QUI", "SEX", "SAB"];

/** Próxima data (AAAA-MM-DD), hoje incluso, que cai no dia da semana pedido. */
export function nextDateFor(dayCode: string, today: string): string {
  const date = new Date(`${today}T00:00:00Z`);
  const wanted = DAYS.indexOf(dayCode);
  if (wanted >= 0) date.setUTCDate(date.getUTCDate() + ((wanted - date.getUTCDay() + 7) % 7));
  return date.toISOString().slice(0, 10);
}

const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/**
 * Data de um treino no ciclo atual do plano: a semana 1 começa na segunda-feira
 * da semana de início e o ciclo de `cycleWeeks` semanas se repete.
 * `start` é uma data (AAAA-MM-DD) ou um instante ISO. Pode cair no passado.
 */
export function planDateFor(
  session: { weekNum: number; dayCode: string },
  start: string,
  today: string,
  cycleWeeks = 4,
): string {
  const day =
    start.length === 10
      ? start
      : new Date(start).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
  const fromMonday = (d: number) => (d + 6) % 7;
  const monday = addDays(day, -fromMonday(new Date(`${day}T00:00:00Z`).getUTCDay()));
  const elapsed = (Date.parse(today) - Date.parse(monday)) / 86_400_000;
  const cycle = Math.max(0, Math.floor(elapsed / (cycleWeeks * 7)));
  return addDays(
    monday,
    (cycle * cycleWeeks + session.weekNum - 1) * 7 + fromMonday(DAYS.indexOf(session.dayCode)),
  );
}

/** Resumo curto do conteúdo, igual no navegador e no servidor. Não é segurança. */
export function garminWorkoutHash(workout: GarminWorkout): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (const char of JSON.stringify(workout)) {
    const code = char.codePointAt(0)!;
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}

export const garminWorkoutKey = (distance: string, code: string) => `${distance}:${code}`;
