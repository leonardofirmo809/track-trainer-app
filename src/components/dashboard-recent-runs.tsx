import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { garminDevice, runDateLabel, runText } from "@/lib/garmin-activities";
import { getRecentStudentRuns } from "@/lib/garmin.functions";

const FIRST = 8;

/** Corridas recebidas do Garmin dos alunos que autorizaram. Some se não houver. */
export function RecentRunsCard() {
  const [all, setAll] = useState(false);
  const { data: runs } = useQuery({
    queryKey: ["recent-student-runs"],
    queryFn: () => getRecentStudentRuns(),
  });
  if (!runs?.length) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Últimas corridas dos alunos</CardTitle>
        <CardDescription>
          Recebidas do Garmin nos últimos 14 dias. Abra para comparar com o previsto.
        </CardDescription>
      </CardHeader>
      <CardContent className="pt-0">
        <ul className="divide-y">
          {(all ? runs : runs.slice(0, FIRST)).map((r) => {
            const row = (
              <>
                <span className="min-w-0 flex-1 basis-40 truncate font-medium">
                  {r.studentName}
                </span>
                <span className="text-muted-foreground">
                  {runText(r)} · {garminDevice(r.device)}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {runDateLabel(r.date)}
                </span>
              </>
            );
            const cls =
              "-mx-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md px-2 py-3 text-sm transition hover:bg-muted/60";
            return (
              <li key={`${r.studentId}-${r.id}`}>
                {r.planType ? (
                  <Link
                    to={`/planilha-${r.planType}`}
                    search={{ aluno: r.studentId }}
                    className={cls}
                  >
                    {row}
                  </Link>
                ) : (
                  <Link to="/alunos/$studentId" params={{ studentId: r.studentId }} className={cls}>
                    {row}
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
        <div className="mt-2 flex flex-wrap gap-2">
          {!all && runs.length > FIRST && (
            <Button variant="ghost" size="sm" onClick={() => setAll(true)}>
              Ver todas ({runs.length})
            </Button>
          )}
          <Button asChild variant="outline" size="sm">
            <Link to="/resultados">Resultados por aluno</Link>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
