import { useQuery } from "@tanstack/react-query";
import { CheckCircle2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { GarminWeek } from "@/components/planilha/GarminExportDialog";
import { runDays, type CompletedRun } from "@/lib/garmin-activities";
import { getGarminRuns } from "@/lib/garmin.functions";

const km = (meters: number) =>
  `${(meters / 1000).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} km`;
const clock = (seconds: number) => {
  const total = Math.round(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};
const dayLabel = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString("pt-BR", {
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    timeZone: "UTC",
  });

function runText(run: CompletedRun) {
  return [
    `${Math.round(run.durationSeconds / 60)} min`,
    run.distanceMeters ? km(run.distanceMeters) : null,
    run.distanceMeters && run.distanceMeters >= 100
      ? `${clock(run.durationSeconds / (run.distanceMeters / 1000))}/km`
      : null,
    run.avgHeartRate ? `${run.avgHeartRate} bpm` : null,
    run.manual ? "digitada à mão" : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Previsto na planilha e realizado no relógio, lado a lado. */
export function CompletedRuns({
  studentId,
  weeks,
  planStart,
  customized,
}: {
  studentId: string;
  weeks: GarminWeek[];
  planStart: string | null;
  /** Editor avançado ativo: a grade desta tela não é a que o atleta segue. */
  customized: boolean;
}) {
  const { data } = useQuery({
    queryKey: ["garmin-runs", studentId],
    queryFn: () => getGarminRuns({ data: { studentId } }),
    enabled: !!studentId,
  });
  if (!data || data.state === "hidden") return null;

  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
  const days =
    data.state === "ready" ? runDays(customized ? [] : weeks, data.runs, planStart, today) : [];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Previsto e realizado</CardTitle>
        <CardDescription>
          Corridas dos últimos 28 dias recebidas do Garmin Connect, ligadas ao treino pela data.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {data.state === "not_allowed" ? (
          <p className="text-sm text-muted-foreground">
            Para ver as corridas aqui, o atleta precisa abrir <strong>Minha conta</strong>, conectar
            a Garmin e permitir que a assessoria veja as corridas.
          </p>
        ) : days.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nenhuma corrida recebida ainda. Elas aparecem depois que o relógio é sincronizado.
          </p>
        ) : (
          <ul className="divide-y">
            {days.map((day) => (
              <li key={day.date} className="grid gap-1 py-3 text-sm sm:grid-cols-[7rem_1fr_1fr]">
                <span className="font-medium">{dayLabel(day.date)}</span>
                <span className="text-muted-foreground">
                  {day.planned
                    ? [
                        day.planned.type,
                        day.planned.minutes ? `${Math.round(day.planned.minutes)} min` : null,
                        day.planned.meters ? km(day.planned.meters) : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    : "—"}
                </span>
                <span>
                  {day.runs.length === 0 ? (
                    <span className="text-muted-foreground">
                      {day.date === today ? "Ainda sem corrida hoje" : "Sem corrida registrada"}
                    </span>
                  ) : (
                    day.runs.map((run) => (
                      <span key={run.id} className="flex items-center gap-1.5">
                        <CheckCircle2 className="size-3.5 shrink-0 text-green-600 dark:text-green-400" />
                        {runText(run)}
                      </span>
                    ))
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
