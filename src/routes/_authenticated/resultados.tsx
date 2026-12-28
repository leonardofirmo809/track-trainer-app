import { createFileRoute, Link } from "@tanstack/react-router";
import { AthletePicker } from "@/components/calendario/AthletePicker";
import { StudentsResults } from "@/components/resultados/StudentsResults";
import { TrainingResults } from "@/components/resultados/TrainingResults";
import { ReviewNotice } from "@/components/revisao/ReviewNotice";
import { Button } from "@/components/ui/button";
import { useOwnStudent } from "@/lib/use-own-student";

type Search = { aluno?: string };

export const Route = createFileRoute("/_authenticated/resultados")({
  validateSearch: (s: Record<string, unknown>): Search =>
    typeof s.aluno === "string" ? { aluno: s.aluno } : {},
  component: ResultsPage,
});

function ResultsPage() {
  const { aluno } = Route.useSearch();
  const navigate = Route.useNavigate();
  const own = useOwnStudent(aluno);
  const studentId = own.self ? own.studentId : (aluno ?? "");
  const open = (id?: string) => void navigate({ search: id ? { aluno: id } : {} });

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="font-display text-2xl font-bold">
          {own.self ? "Meus resultados" : "Resultados dos treinos"}
        </h1>
        {!own.self && <AthletePicker value={studentId} onChange={open} />}
        {aluno && (
          <Button variant="ghost" size="sm" onClick={() => open()}>
            {own.self ? "Ver alunos" : "Ver todos"}
          </Button>
        )}
        {/* Treinador que também corre. */}
        {!own.self && !aluno && own.studentId && (
          <Button variant="outline" size="sm" onClick={() => open(own.studentId)}>
            Meus resultados
          </Button>
        )}
        <Button asChild variant="ghost" size="sm" className="sm:ml-auto">
          <Link to="/resultados/revisar" search={aluno ? { aluno } : {}}>
            Corridas para revisar
          </Link>
        </Button>
      </div>
      {(studentId || !own.self) && <ReviewNotice studentId={studentId || undefined} />}
      {studentId ? (
        <TrainingResults key={studentId} studentId={studentId} />
      ) : own.self ? (
        <p className="text-sm text-muted-foreground">
          {own.failed
            ? "Não foi possível carregar seu cadastro. Atualize a página."
            : own.loading
              ? "Carregando…"
              : "Complete seu cadastro de corredor para ver seus resultados."}
        </p>
      ) : (
        <StudentsResults onOpen={open} />
      )}
    </div>
  );
}
