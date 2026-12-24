import type { ReactNode } from "react";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import { AlertTriangle, Footprints, MessageSquareText, MoreVertical, Watch } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { runText, runTimeLabel, runTypeLabel } from "@/lib/garmin-activities";
import { cn } from "@/lib/utils";
import { intensityOf, segmentsOf, type CalendarEntry } from "@/lib/training-calendar";
import type { LinkedRun, Outcome } from "@/lib/training-match";
import {
  GARMIN_LABEL,
  INTENSITY,
  STATUS,
  StepsChart,
  kmText,
  minutesText,
  shortDay,
  workoutName,
  type GarminStatus,
} from "./shared";

type CardProps = {
  entry: CalendarEntry;
  ftp: number;
  outcome: Outcome;
  garmin: GarminStatus | null;
  /** Na semana cabe mais que no mês. */
  detailed: boolean;
};

const plannedText = (e: Pick<CalendarEntry, "minutes" | "meters">) =>
  [e.minutes ? minutesText(e.minutes) : null, e.meters ? kmText(e.meters) : null]
    .filter(Boolean)
    .join(" · ");

/** Só o desenho; também usado como a cópia que acompanha o ponteiro. */
export function WorkoutCardBody({ entry, ftp, outcome, garmin, detailed }: CardProps) {
  const { workout } = entry;
  const { run, percent } = outcome;
  const status = STATUS[outcome.status];
  const onGarmin = garmin === "sent" || garmin === "plan";
  const intensity = intensityOf(workout, ftp);
  const planned = [plannedText(entry), intensity && INTENSITY[intensity]]
    .filter(Boolean)
    .join(" · ");
  return (
    <div
      className={cn("rounded-md border border-l-4 bg-card p-2 text-left shadow-xs", status.border)}
    >
      <div className="flex items-start gap-1 pr-6">
        <Footprints
          className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
          aria-label="Corrida"
        />
        <p className="text-xs font-semibold leading-tight break-words">{workoutName(workout)}</p>
      </div>
      {run && <p className="mt-1 text-[11px] font-medium">{runText(run)}</p>}
      {planned && (
        <p className="mt-1 text-[11px] text-muted-foreground">
          {run && "Previsto: "}
          {planned}
        </p>
      )}
      {workout.sections.length > 0 && (detailed || !run) && (
        <StepsChart segments={segmentsOf(workout, ftp)} className="mt-1.5 h-5" />
      )}
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
        <span className={cn("flex items-center gap-1 font-medium", status.text)}>
          <status.icon className="size-3 shrink-0" aria-hidden />
          {status.label}
          {percent !== null && ` · ${percent}% do previsto`}
        </span>
        {run && run.date !== entry.date && (
          <span className="text-muted-foreground">Correu em {shortDay(run.date)}</span>
        )}
        {outcome.status === "done" && !run && (
          <span className="text-muted-foreground">Marcado à mão</span>
        )}
        {workout.note && (
          <MessageSquareText className="size-3 text-muted-foreground" aria-label="Tem observação" />
        )}
        {garmin && garmin !== "none" && !run && (
          <span
            className={cn(
              "flex items-center gap-1",
              onGarmin ? "text-muted-foreground" : "text-destructive",
            )}
          >
            {onGarmin ? <Watch className="size-3" /> : <AlertTriangle className="size-3" />}
            {GARMIN_LABEL[garmin]}
          </span>
        )}
      </div>
    </div>
  );
}

/** Corrida que não está no card de um treino deste dia. Fica sempre no dia em que foi corrida. */
export function RunCard({
  run,
  workout,
  onOpen,
}: {
  run: LinkedRun;
  /** O treino dela, previsto para outro dia. */
  workout: CalendarEntry | null;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      data-corrida={run.id}
      className="block w-full rounded-md border border-l-4 border-l-slate-400 bg-card p-2 text-left text-[11px] shadow-xs hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring"
    >
      <span className="flex items-center gap-1 text-xs font-semibold">
        <Footprints className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        {run.type ? runTypeLabel(run.type) : "Corrida"}
        {run.startedAt && (
          <span className="font-normal text-muted-foreground">
            {runTimeLabel(run.startedAt, run.utcOffset)}
          </span>
        )}
      </span>
      <span className="mt-1 block font-medium">{runText(run)}</span>
      <span className="mt-1 block text-muted-foreground">
        {workout
          ? `Do treino de ${shortDay(workout.date)}: ${workoutName(workout.workout)}`
          : run.ref === "elsewhere"
            ? "De um treino de outra data"
            : run.ref === "none"
              ? "Atividade extra"
              : "Sem treino ligado. Toque para ligar"}
      </span>
    </button>
  );
}

export function WorkoutCard({
  draggable,
  menu,
  onOpen,
  ...card
}: CardProps & { draggable: boolean; menu: ReactNode; onOpen: () => void }) {
  const { entry } = card;
  const drag = useDraggable({ id: entry.id, disabled: !draggable });
  const drop = useDroppable({
    id: `antes:${entry.id}`,
    data: { date: entry.date, before: entry.id },
  });
  return (
    <div
      ref={drop.setNodeRef}
      className={cn("relative", drag.isDragging && "opacity-40")}
      data-treino={entry.id}
    >
      {drop.isOver && !drag.isDragging && (
        <div className="absolute inset-x-0 -top-1 h-0.5 rounded bg-primary" />
      )}
      <div
        ref={drag.setNodeRef}
        {...drag.listeners}
        {...drag.attributes}
        role="button"
        tabIndex={0}
        aria-label={`Abrir ${workoutName(entry.workout)}`}
        className={cn(
          "w-full rounded-md focus-visible:outline-2 focus-visible:outline-ring",
          draggable ? "cursor-grab" : "cursor-pointer",
        )}
        onClick={onOpen}
        onKeyDown={(e) => {
          if (e.key === "Enter") onOpen();
        }}
      >
        <WorkoutCardBody {...card} />
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            size="icon"
            variant="ghost"
            className="absolute right-0.5 top-0.5 size-7"
            aria-label={`Opções de ${workoutName(entry.workout)}`}
          >
            <MoreVertical className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">{menu}</DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
