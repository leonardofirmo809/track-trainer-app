import { useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { garminCredit, runDateLabel, runKm } from "@/lib/garmin-activities";
import { getRecentStudentRuns } from "@/lib/garmin.functions";
import { hoursText, runsByStudent } from "@/lib/training-results";

/** Para o treinador: um resumo por aluno. Tocar abre os resultados dele. */
export function StudentsResults({ onOpen }: { onOpen: (studentId: string) => void }) {
  const { data, isError, isPending } = useQuery({
    queryKey: ["recent-student-runs"],
    queryFn: () => getRecentStudentRuns(),
  });
  const students = runsByStudent(data ?? []);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Alunos que correram</CardTitle>
        <CardDescription>
          Corridas recebidas do Garmin nos últimos 14 dias. Toque no aluno para comparar com o
          previsto.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {isPending ? (
          <p className="text-sm text-muted-foreground">Carregando…</p>
        ) : isError ? (
          <p role="alert" className="text-sm text-destructive">
            Não foi possível carregar as corridas. Atualize a página.
          </p>
        ) : students.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nenhuma corrida recebida. O aluno precisa conectar o Garmin em Minha conta e permitir
            que a assessoria veja as corridas.
          </p>
        ) : (
          <ul className="divide-y">
            {students.map((s) => (
              <li key={s.studentId}>
                <button
                  type="button"
                  onClick={() => onOpen(s.studentId)}
                  className="flex w-full items-center gap-3 rounded-md py-3 text-left text-sm transition hover:bg-muted/60"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{s.studentName}</span>
                    <span className="text-muted-foreground">
                      {[
                        s.runs === 1 ? "1 corrida" : `${s.runs} corridas`,
                        s.meters ? runKm(s.meters) : null,
                        hoursText(s.seconds),
                        `última ${runDateLabel(s.last)}`,
                        garminCredit(s.devices),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
