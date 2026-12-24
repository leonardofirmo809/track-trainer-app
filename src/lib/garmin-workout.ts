// Converte um treino da planilha no formato "Workout" da Training API.
// Fonte dos campos: training-api-workouts.json (portal da Garmin). O arquivo não
// diz duas coisas, tiradas de três integrações públicas que citam a "Training API
// Specification V2" e ainda por confirmar com um envio real:
//   * as etapas de um bloco de repetição vão em `steps`, dentro do bloco, e
//     stepOrder é uma contagem só, com o bloco antes das etapas dele;
//   * o alvo PACE é velocidade em m/s, e o limite baixo é o ritmo mais lento.
// Zona sem um dos limites (Z5 não tem teto) segue OPEN, com o ritmo no texto:
// inventar o limite que falta mudaria a prescrição.
import { z } from "zod";

const zone = z.string().trim().min(1).max(10);
const singleItem = z.object({
  kind: z.literal("single"),
  value: z.number().positive().max(100_000),
  unit: z.enum(["min", "sec", "m"]),
  zone,
});
const item = z.discriminatedUnion("kind", [
  singleItem,
  z.object({
    kind: z.literal("intervals"),
    reps: z.number().int().min(1).max(50),
    on: singleItem,
    off: singleItem,
  }),
  z.object({
    kind: z.literal("test"),
    meters: z.number().positive().max(100_000),
    label: z.string().trim().max(120),
    note: z.string().trim().max(300).optional(),
  }),
]);

export const garminWorkoutInput = z.object({
  code: z.string().trim().max(40),
  type: z.string().trim().min(1).max(60),
  /** Observação do treino, para a descrição na Garmin. */
  note: z.string().trim().max(900).optional(),
  sections: z
    .array(
      z.object({
        name: z.enum(["warmup", "main", "recovery", "complement"]),
        items: z.array(item).max(50),
      }),
    )
    .min(1)
    .max(20),
  /** Ritmo de cada zona em segundos por km. */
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

type ZonePace = { id: string; paceSlowSec: number | null; paceFastSec: number | null };

/** Treino da planilha + zonas do atleta. Usado no envio e no arquivo .FIT. */
export function garminInputFrom(workout: unknown, zones: ZonePace[] | null): GarminWorkoutInput {
  const { code, type, note, sections } = workout as GarminWorkoutInput;
  const paces = (zones ?? []).map((z) => ({
    zone: z.id,
    slowSec: z.paceSlowSec,
    fastSec: z.paceFastSec,
  }));
  return { code, type, note, sections, paces };
}

type Intensity = "ACTIVE" | "WARMUP" | "COOLDOWN" | "RECOVERY" | "INTERVAL";
export type GarminWorkoutStep = {
  type: "WorkoutStep";
  stepOrder: number;
  intensity: Intensity;
  description: string;
  durationType: "TIME" | "DISTANCE";
  durationValue: number;
} & (
  | { targetType: "OPEN" }
  /** m/s; Low é o ritmo mais lento. */
  | { targetType: "PACE"; targetValueLow: number; targetValueHigh: number }
);
export type GarminRepeatStep = {
  type: "WorkoutRepeatStep";
  stepOrder: number;
  repeatType: "REPEAT_UNTIL_STEPS_CMPLT";
  repeatValue: number;
  /** false: a última recuperação também foi prescrita. */
  skipLastRestStep: false;
  steps: GarminWorkoutStep[];
};
export type GarminWorkout = {
  workoutName: string;
  description: string;
  sport: "RUNNING";
  steps: (GarminWorkoutStep | GarminRepeatStep)[];
};

const SECTION_INTENSITY = {
  warmup: "WARMUP",
  main: "ACTIVE",
  recovery: "COOLDOWN",
  complement: "ACTIVE",
} as const;

/** Conta também os blocos e as etapas dentro deles. */
const MAX_STEPS = 100;

/** Segundos por km → m/s. Ritmo menor é velocidade maior. */
const metersPerSecond = (secPerKm: number) => Math.round(1_000_000 / secPerKm) / 1000;

const clock = (seconds: number) => {
  const total = Math.round(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

const STEP_LABEL: Record<Intensity, string> = {
  WARMUP: "Aquecimento",
  ACTIVE: "Corrida",
  INTERVAL: "Tiro",
  RECOVERY: "Recuperação",
  COOLDOWN: "Desaquecimento",
};

/**
 * A especificação não informa o limite de `description`. Usamos o menor valor
 * citado por uma integração pública, a confirmar com a Garmin.
 */
export const MAX_DESCRIPTION = 1024;

const amount = (step: GarminWorkoutStep) => {
  const value = step.durationValue;
  if (step.durationType === "DISTANCE")
    return value < 1000 ? `${value} m` : `${String(value / 1000).replace(".", ",")} km`;
  const total = Math.round(value);
  const [min, sec] = [Math.floor(total / 60), total % 60];
  return [min && `${min} min`, sec && `${sec} s`].filter(Boolean).join(" ");
};

/**
 * O Garmin Connect não mostra as etapas de treinos de outros aplicativos; este
 * texto, feito das próprias etapas, vai na descrição. A observação do treino
 * entra inteira: se faltar espaço, saem primeiro os ritmos e depois as linhas.
 */
export function garminDescription(steps: GarminWorkout["steps"], note?: string): string {
  const summary = (withPace: boolean) => {
    const text = (step: GarminWorkoutStep) =>
      `${amount(step)} ${withPace ? step.description : step.description.replace(/ \([^()]*\/km\)$/, "")}`;
    return steps.map((step) =>
      step.type === "WorkoutRepeatStep"
        ? `- ${step.repeatValue}x: ${step.steps.map(text).join(" + ")}`
        : `- ${STEP_LABEL[step.intensity]}: ${text(step)}`,
    );
  };
  const tail = note ? `\nObservação: ${note}` : "";
  const room = MAX_DESCRIPTION - tail.length;
  let lines = summary(true);
  if (lines.join("\n").length > room) lines = summary(false);
  if (lines.join("\n").length > room) {
    const rest = "- (continua no relógio)";
    while (lines.length > 0 && [...lines, rest].join("\n").length > room) lines.pop();
    lines.push(rest);
  }
  return lines.join("\n") + tail;
}

/** Lança erro se o treino não tiver etapas ou tiver etapas demais. */
export function toGarminWorkout(input: GarminWorkoutInput): GarminWorkout {
  const steps: GarminWorkout["steps"] = [];
  let order = 0;

  const zoneText = (id: string) => {
    const pace = input.paces.find((p) => p.zone === id);
    if (pace?.fastSec && pace.slowSec)
      return `${id} (${clock(pace.fastSec)} a ${clock(pace.slowSec)}/km)`;
    if (pace?.slowSec) return `${id} (mais rápido que ${clock(pace.slowSec)}/km)`;
    if (pace?.fastSec) return `${id} (mais lento que ${clock(pace.fastSec)}/km)`;
    return id;
  };
  const targetOf = (id: string) => {
    const pace = input.paces.find((p) => p.zone === id);
    return pace?.fastSec && pace.slowSec
      ? {
          targetType: "PACE" as const,
          targetValueLow: metersPerSecond(pace.slowSec),
          targetValueHigh: metersPerSecond(pace.fastSec),
        }
      : { targetType: "OPEN" as const };
  };
  const single = (s: z.infer<typeof singleItem>, intensity: Intensity): GarminWorkoutStep => ({
    type: "WorkoutStep",
    stepOrder: ++order,
    intensity,
    description: zoneText(s.zone),
    durationType: s.unit === "m" ? "DISTANCE" : "TIME",
    durationValue: s.unit === "min" ? Math.round(s.value * 60) : s.value,
    ...targetOf(s.zone),
  });

  for (const section of input.sections)
    for (const it of section.items) {
      if (it.kind === "single") steps.push(single(it, SECTION_INTENSITY[section.name]));
      else if (it.kind === "test")
        steps.push({
          type: "WorkoutStep",
          stepOrder: ++order,
          intensity: "ACTIVE",
          description: [it.label || "Teste", it.note].filter(Boolean).join(". "),
          durationType: "DISTANCE",
          durationValue: it.meters,
          targetType: "OPEN",
        });
      else if (it.reps === 1) steps.push(single(it.on, "INTERVAL"), single(it.off, "RECOVERY"));
      else
        steps.push({
          type: "WorkoutRepeatStep",
          stepOrder: ++order,
          repeatType: "REPEAT_UNTIL_STEPS_CMPLT",
          repeatValue: it.reps,
          skipLastRestStep: false,
          steps: [single(it.on, "INTERVAL"), single(it.off, "RECOVERY")],
        });
    }

  if (order === 0 || order > MAX_STEPS)
    throw new Error("Garmin: treino sem etapas ou com etapas demais.");
  return {
    workoutName: [input.code, input.type].filter(Boolean).join(" "),
    description: garminDescription(steps, input.note),
    sport: "RUNNING",
    steps,
  };
}

/**
 * false = a Garmin devolveu etapas com outra estrutura (blocos, repetições ou
 * quantidade). Resposta sem etapas não permite conferir e conta como igual.
 */
export function sameGarminStructure(sent: GarminWorkout, returned: unknown): boolean {
  if (!Array.isArray(returned)) return true;
  type Loose = { type?: unknown; repeatValue?: unknown; steps?: unknown } | null;
  const shape = (steps: unknown[]): string =>
    steps
      .map((step) => {
        const s = step as Loose;
        return s?.type === "WorkoutRepeatStep"
          ? `${s.repeatValue}(${shape(Array.isArray(s.steps) ? s.steps : [])})`
          : "s";
      })
      .join(",");
  return shape(sent.steps) === shape(returned);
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

/** A chave que um treino do calendário, aplicado de uma planilha, tem na planilha. */
export function planKeyOfSource(source: string | null | undefined): string | null {
  const parts = (source ?? "").split(":");
  return parts.length === 6 ? garminWorkoutKey(parts[0], parts[5].replace(/#\d+$/, "")) : null;
}

/** Um treino já enviado pela planilha ou pelo calendário. */
export type GarminSlot = { date: string; key: string | null; hash: string };

/**
 * O mesmo treino já foi enviado pelo outro caminho? Mesmo dia e mesmo treino da
 * planilha, ou mesmo dia e conteúdo idêntico. Dois treinos diferentes no dia podem.
 */
export const sentElsewhere = (mine: GarminSlot, others: GarminSlot[]) =>
  others.some(
    (o) =>
      o.date === mine.date &&
      ((mine.key !== null && o.key === mine.key) || (mine.hash !== "" && o.hash === mine.hash)),
  );
