import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import {
  CheckCircle2,
  CircleDashed,
  CircleDot,
  CircleHelp,
  Clock,
  Footprints,
  MessageCircleQuestion,
} from "lucide-react";
import { GarminCredit } from "@/components/garmin-credit";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import {
  garminDevice,
  runDateLabel,
  runKm,
  runText,
  runTimeLabel,
  runTypeLabel,
} from "@/lib/garmin-activities";
import type { CompletedRun } from "@/lib/completed-run";
import { addDays } from "@/lib/plan-moves";
import { RunDetailsDialog } from "@/components/resultados/RunDetailsDialog";
import { getTrainingResults } from "@/lib/training-results.functions";
import {
  hoursText,
  paceText,
  resultTotals,
  type PlannedWorkout,
  type ResultDay,
  type ResultStatus,
  type ResultWeek,
} from "@/lib/training-results";
import { cn } from "@/lib/utils";

const STATUS: Record<ResultStatus, { label: string; icon: typeof Clock; cls: string }> = {
  done: { label: "Feito", icon: CheckCircle2, cls: "text-green-700 dark:text-green-400" },
  partial: { label: "Parcial", icon: CircleDot, cls: "text-yellow-800 dark:text-yellow-300" },
  review: { label: "Confirme a corrida", icon: MessageCircleQuestion, cls: "text-foreground" },
  otherDay: { label: "Treino de outro dia", icon: Footprints, cls: "text-muted-foreground" },
  missed: { label: "Sem corrida", icon: CircleDashed, cls: "text-destructive" },
  today: { label: "Hoje", icon: Clock, cls: "text-primary" },
  upcoming: { label: "A fazer", icon: Clock, cls: "text-muted-foreground" },
  extra: { label: "Corrida extra", icon: Footprints, cls: "text-foreground" },
  unknown: { label: "Sem informação", icon: CircleHelp, cls: "text-muted-foreground" },
};

const dayMonth = (date: string) => `${date.slice(8)}/${date.slice(5, 7)}`;

const plannedText = (p: PlannedWorkout) =>
  [
    p.name,
    p.minutes ? `${Math.round(p.minutes)} min` : null,
    p.meters ? runKm(p.meters) : null,
    p.from ? `adiantado de ${dayMonth(p.from)}` : null,
    p.ranOn ? `corrido em ${dayMonth(p.ranOn)}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

export function TrainingResults({ studentId }: { studentId: string }) {
  const [open, setOpen] = useState<CompletedRun | null>(null);
  const { data, isError, isPending } = useQuery({
    queryKey: ["training-results", studentId],
    queryFn: () => getTrainingResults({ data: { studentId } }),
    refetchInterval: 120_000,
  });
  if (isPending) return <p className="text-sm text-muted-foreground">Carregando…</p>;
  if (isError)
    return (
      <p role="alert" className="text-sm text-destructive">
        Não foi possível carregar os resultados deste atleta. Atualize a página ou volte para a
        lista.
      </p>
    );

  const totals = resultTotals(data.weeks);
  return (
    <div className="space-y-4">
      {!data.receiving && <NotReceiving self={data.self} />}
      {data.weeks.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Nenhum treino nem corrida nas últimas 4 semanas.
        </p>
      ) : (
        <>
          <section aria-label="Resumo das últimas 4 semanas" className="space-y-2">
            <div>
              <h2 className="text-sm font-medium text-muted-foreground">Últimas 4 semanas</h2>
              {totals.runs > 0 && (
                <GarminCredit
                  label="Calculado com dados de"
                  devices={data.weeks.flatMap((w) =>
                    w.days.flatMap((d) => d.runs.map((r) => r.device)),
                  )}
                />
              )}
            </div>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Total
                label="Treinos feitos"
                value={totals.due ? `${totals.done} de ${totals.due}` : "—"}
              />
              <Total label="Distância" value={totals.meters ? runKm(totals.meters) : "—"} />
              <Total label="Tempo correndo" value={totals.runs ? hoursText(totals.seconds) : "—"} />
              <Total label="Ritmo médio" value={paceText(totals.pacedSeconds, totals.meters)} />
            </div>
          </section>
          {data.weeks.map((week, i) => (
            <WeekCard key={week.monday} week={week} current={i === 0} onOpen={setOpen} />
          ))}
        </>
      )}
      {open && <RunDetailsDialog studentId={studentId} run={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function NotReceiving({ self }: { self: boolean }) {
  return (
    <Card>
      <CardContent className="flex flex-wrap items-center gap-3 p-4 text-sm">
        <p className="min-w-0 flex-1 basis-60">
          {self
            ? "Suas corridas ainda não chegam ao app. Em Minha conta você vê se a conexão com o Garmin já está disponível para você."
            : "As corridas deste atleta não aparecem para você. Ele precisa abrir Minha conta, conectar o Garmin e permitir que a assessoria veja as corridas."}
        </p>
        {self && (
          <Button asChild size="sm" variant="outline">
            <Link to="/minha-conta">Abrir Minha conta</Link>
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

function Total({ label, value }: { label: string; value: string }) {
  return (
    <Card>
      <CardContent className="p-4">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="mt-1 font-display text-xl font-bold tabular-nums">{value}</p>
      </CardContent>
    </Card>
  );
}

function WeekCard({
  week,
  current,
  onOpen,
}: {
  week: ResultWeek;
  current: boolean;
  onOpen: (run: CompletedRun) => void;
}) {
  const range = `${dayMonth(week.monday)} a ${dayMonth(addDays(week.monday, 6))}`;
  return (
    <Card>
      <CardHeader className="space-y-2 pb-2">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <CardTitle className="text-base">
            {current ? `Esta semana · ${range}` : `Semana de ${range}`}
          </CardTitle>
          <span className="text-sm text-muted-foreground">
            {[
              week.total
                ? `${week.done} de ${week.total} ${week.total === 1 ? "treino" : "treinos"}`
                : null,
              week.extras ? `${week.extras} ${week.extras === 1 ? "extra" : "extras"}` : null,
              week.meters ? runKm(week.meters) : null,
              week.seconds ? hoursText(week.seconds) : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </div>
        {week.total > 0 && (
          <Progress
            value={(week.done / week.total) * 100}
            className="h-1.5"
            aria-label={`${week.done} de ${week.total} treinos feitos`}
          />
        )}
      </CardHeader>
      <CardContent>
        <ul className="divide-y">
          {week.days.map((day) => (
            <DayRow key={day.date} day={day} onOpen={onOpen} />
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function DayRow({ day, onOpen }: { day: ResultDay; onOpen: (run: CompletedRun) => void }) {
  const { label, icon: Icon, cls } = STATUS[day.status];
  return (
    <li className="grid gap-x-4 gap-y-1 py-3 text-sm sm:grid-cols-[9rem_1fr_1fr]">
      <div className="flex items-center justify-between gap-2 sm:block">
        <span className="font-medium">{runDateLabel(day.date)}</span>
        <span className={cn("flex items-center gap-1 text-xs font-medium", cls)}>
          <Icon className="size-3.5 shrink-0" aria-hidden />
          {label}
        </span>
      </div>
      <div>
        <p className="text-xs text-muted-foreground">Previsto</p>
        {day.planned.length === 0 ? (
          <p className="text-muted-foreground">Nenhum treino neste dia</p>
        ) : (
          day.planned.map((p, i) => <p key={i}>{plannedText(p)}</p>)
        )}
      </div>
      <div>
        <p className="text-xs text-muted-foreground">Realizado</p>
        {day.runs.map((run) => (
          <div key={run.id}>
            <p className="font-medium">{runText(run)}</p>
            <p className="text-xs text-muted-foreground">
              {garminDevice(run.device)} ·{" "}
              {run.startedAt && run.type && (
                <>
                  {runTypeLabel(run.type)} às {runTimeLabel(run.startedAt, run.utcOffset)} ·{" "}
                </>
              )}
              <button
                type="button"
                onClick={() => onOpen(run)}
                className="py-1 font-medium text-primary underline-offset-2 hover:underline"
              >
                Ver detalhes
              </button>
            </p>
          </div>
        ))}
        {day.runs.length === 0 && (
          <p className="text-muted-foreground">
            {day.status === "done"
              ? day.planned.some((p) => p.ranOn)
                ? "Corrido em outro dia"
                : "Marcado como feito no calendário"
              : day.status === "unknown"
                ? "Sem informação de corrida neste dia"
                : day.status === "missed"
                  ? "Nenhuma corrida recebida"
                  : "—"}
          </p>
        )}
      </div>
    </li>
  );
}
