import type { ReactNode } from "react";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import {
  AlertTriangle,
  CheckCircle2,
  Footprints,
  MessageSquareText,
  MoreVertical,
  Watch,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { intensityOf, plannedOf, segmentsOf, type CalendarEntry } from "@/lib/training-calendar";
import {
  GARMIN_LABEL,
  INTENSITY,
  StepsChart,
  kmText,
  minutesText,
  workoutName,
  type GarminStatus,
} from "./shared";

type CardProps = {
  entry: CalendarEntry;
  ftp: number;
  done: boolean;
  missed: boolean;
  garmin: GarminStatus | null;
};

/** Só o desenho; também usado como a cópia que acompanha o ponteiro. */
export function WorkoutCardBody({ entry, ftp, done, missed, garmin }: CardProps) {
  const { workout } = entry;
  const { minutes, meters } = plannedOf(workout, ftp);
  const intensity = INTENSITY[intensityOf(workout, ftp)];
  return (
    <div
      className={cn(
        "rounded-md border border-l-4 bg-card p-2 text-left shadow-xs",
        intensity.border,
        done && "bg-success/10",
      )}
    >
      <div className="flex items-start gap-1 pr-6">
        <Footprints
          className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
          aria-label="Corrida"
        />
        <p className="text-xs font-semibold leading-tight break-words">{workoutName(workout)}</p>
      </div>
      <p className="mt-1 text-[11px] text-muted-foreground">
        {[
          minutes !== null ? minutesText(minutes) : null,
          meters !== null ? kmText(meters) : null,
          intensity.label,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      <StepsChart segments={segmentsOf(workout, ftp)} className="mt-1.5 h-5" />
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] empty:hidden">
        {done && (
          <span className="flex items-center gap-1 text-success">
            <CheckCircle2 className="size-3" /> Feito
          </span>
        )}
        {missed && <span className="text-muted-foreground">Não feito</span>}
        {workout.note && (
          <MessageSquareText className="size-3 text-muted-foreground" aria-label="Tem observação" />
        )}
        {garmin && garmin !== "none" && (
          <span
            className={cn(
              "flex items-center gap-1",
              garmin === "sent" ? "text-muted-foreground" : "text-destructive",
            )}
          >
            {garmin === "sent" ? (
              <Watch className="size-3" />
            ) : (
              <AlertTriangle className="size-3" />
            )}
            {GARMIN_LABEL[garmin]}
          </span>
        )}
      </div>
    </div>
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
