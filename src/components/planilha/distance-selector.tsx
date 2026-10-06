import { Link } from "@tanstack/react-router";
import { Route as RouteIcon, Lock } from "lucide-react";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

type Distance = "5km" | "10km" | "21km" | "42km";

const OPTIONS: { id: Distance; route: "/planilha-5km" | "/planilha-10km" | "/planilha-21km" | "/planilha-42km"; title: string }[] = [
  { id: "5km", route: "/planilha-5km", title: "5 km" },
  { id: "10km", route: "/planilha-10km", title: "10 km" },
  { id: "21km", route: "/planilha-21km", title: "21 km" },
  { id: "42km", route: "/planilha-42km", title: "42 km" },
];

export function DistanceSelector({
  current,
  lockedDistances = [],
}: {
  current: Distance;
  /** Distances the viewer's company plan doesn't unlock for NEW plans — a
   * preview only (see getMyTrainingPlanLocks). The tab stays clickable:
   * navigating there still shows an existing plan for that distance, if
   * the student already has one. */
  lockedDistances?: Distance[];
}) {
  return (
    <TooltipProvider>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {OPTIONS.map((opt) => {
          const active = opt.id === current;
          const locked = lockedDistances.includes(opt.id);
          const card = (
            <Link
              key={opt.id}
              to={opt.route}
              className={cn(
                "group rounded-lg border-2 p-4 transition flex flex-col gap-1.5 min-h-24",
                active
                  ? "border-primary bg-primary/5 shadow-sm"
                  : "border-border bg-card hover:border-primary/40 hover:bg-muted/40"
              )}
              aria-current={active ? "page" : undefined}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className={cn(
                      "inline-flex size-8 items-center justify-center rounded-md",
                      active ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"
                    )}
                  >
                    <RouteIcon className="size-4" />
                  </span>
                  <span className={cn("font-display text-lg font-bold", active && "text-primary")}>
                    {opt.title}
                  </span>
                </div>
                {locked && (
                  <span className="inline-flex size-6 items-center justify-center rounded-full bg-muted text-muted-foreground shrink-0">
                    <Lock className="size-3.5" />
                  </span>
                )}
              </div>
              {locked && (
                <p className="text-[11px] text-muted-foreground leading-tight">Disponível no Plano Completo</p>
              )}
            </Link>
          );
          if (!locked) return card;
          return (
            <Tooltip key={opt.id}>
              <TooltipTrigger asChild>{card}</TooltipTrigger>
              <TooltipContent side="top" className="max-w-56 text-xs">
                Esta distância está disponível apenas no Plano Completo. Alunos que já têm planilha de {opt.title}
                continuam com acesso normal.
              </TooltipContent>
            </Tooltip>
          );
        })}
      </div>
    </TooltipProvider>
  );
}
