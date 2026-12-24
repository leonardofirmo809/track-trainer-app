import type { getTrainingCalendar } from "@/lib/training-calendar.functions";
import type { CalendarEntry, CalendarWorkout, Segment } from "@/lib/training-calendar";
import type { OutcomeStatus } from "@/lib/training-match";
import { garminInputFrom, toGarminWorkout } from "@/lib/garmin-workout";
import {
  CheckCircle2,
  CircleDashed,
  CircleDot,
  CircleHelp,
  Clock,
  MessageCircleQuestion,
  type LucideIcon,
} from "lucide-react";

export type CalendarData = Awaited<ReturnType<typeof getTrainingCalendar>>;
export type GarminStatus = NonNullable<CalendarData["garmin"]>[string];

export const errorText = async (e: unknown) =>
  e instanceof Response
    ? await e.text()
    : e instanceof Error && e.message
      ? e.message
      : "Algo deu errado. Tente novamente.";

export const dayText = (date: string, options: Intl.DateTimeFormatOptions) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString("pt-BR", { ...options, timeZone: "UTC" });
export const shortDay = (date: string) =>
  dayText(date, { weekday: "short", day: "2-digit", month: "2-digit" });

export const minutesText = (minutes: number) => {
  const total = Math.round(minutes);
  if (total < 60) return `${total} min`;
  return `${Math.floor(total / 60)}h${total % 60 ? String(total % 60).padStart(2, "0") : ""}`;
};
export const kmText = (meters: number) =>
  `${(meters / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} km`;

export const workoutName = (w: CalendarWorkout) => [w.code, w.type].filter(Boolean).join(" ");

export const INTENSITY = { low: "Leve", moderate: "Moderado", high: "Forte" } as const;

/** A cor nunca vem sozinha: sempre com o ícone e o texto. */
export const STATUS: Record<
  OutcomeStatus,
  { label: string; icon: LucideIcon; border: string; text: string }
> = {
  planned: {
    label: "Planejado",
    icon: Clock,
    border: "border-l-blue-600 dark:border-l-blue-400",
    text: "text-blue-700 dark:text-blue-400",
  },
  done: {
    label: "Feito",
    icon: CheckCircle2,
    border: "border-l-green-600 dark:border-l-green-500 bg-success/10",
    text: "text-green-700 dark:text-green-400",
  },
  partial: {
    label: "Parcial",
    icon: CircleDot,
    border: "border-l-yellow-400 bg-yellow-400/10",
    text: "text-yellow-800 dark:text-yellow-300",
  },
  missed: {
    label: "Não feito",
    icon: CircleDashed,
    border: "border-l-red-600 dark:border-l-red-500",
    text: "text-red-700 dark:text-red-400",
  },
  review: {
    label: "Confirme a corrida",
    icon: MessageCircleQuestion,
    border: "border-l-slate-400",
    text: "text-foreground",
  },
  unknown: {
    label: "Sem informação",
    icon: CircleHelp,
    border: "border-l-slate-400",
    text: "text-muted-foreground",
  },
};

export const GARMIN_LABEL: Record<GarminStatus, string> = {
  none: "Não enviado ao Garmin",
  sent: "No Garmin",
  plan: "No Garmin, pela planilha",
  changed: "Mudou depois do envio",
  moved: "Data antiga no Garmin",
  unconfirmed: "Envio não confirmado",
};

const ZONE_CLASS = {
  Z1: "bg-zone-1",
  Z2: "bg-zone-2",
  Z3: "bg-zone-3",
  Z4: "bg-zone-4",
  Z5: "bg-zone-5",
} as const;

/** Largura = tempo da etapa; altura = zona. */
export function StepsChart({ segments, className }: { segments: Segment[]; className?: string }) {
  return (
    <div className={`flex items-end gap-px ${className ?? "h-5"}`} aria-hidden>
      {segments.map((s, i) => (
        <div
          key={i}
          className={`min-w-px rounded-[1px] ${ZONE_CLASS[s.zone]}`}
          style={{ flexGrow: s.seconds, flexBasis: 0, height: `${Number(s.zone[1]) * 20}%` }}
        />
      ))}
    </div>
  );
}

/** As etapas em texto, iguais às enviadas ao relógio. */
export function stepLines(entry: CalendarEntry, zones: CalendarData["zones"]): string[] {
  try {
    const input = garminInputFrom({ ...entry.workout, note: undefined }, zones);
    return toGarminWorkout(input)
      .description.split("\n")
      .map((l) => l.replace(/^- /, ""));
  } catch {
    return [];
  }
}
