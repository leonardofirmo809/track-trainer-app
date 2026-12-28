import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { REVIEW_KINDS, ReviewCenter, type ReviewSearch } from "@/components/revisao/ReviewCenter";
import { Button } from "@/components/ui/button";
import type { ReviewKind } from "@/lib/run-review";
import { useOwnStudent } from "@/lib/use-own-student";

const day = (v: unknown) =>
  typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v))
    ? v
    : undefined;

export const Route = createFileRoute("/_authenticated/resultados_/revisar")({
  validateSearch: (s: Record<string, unknown>): ReviewSearch => {
    const search: ReviewSearch = {
      aluno: typeof s.aluno === "string" ? s.aluno : undefined,
      tipo: REVIEW_KINDS.includes(s.tipo as ReviewKind) ? (s.tipo as ReviewKind) : undefined,
      situacao: s.situacao === "depois" || s.situacao === "resolvidas" ? s.situacao : undefined,
      de: day(s.de),
      ate: day(s.ate),
    };
    return Object.fromEntries(Object.entries(search).filter(([, v]) => v !== undefined));
  },
  component: ReviewPage,
});

function ReviewPage() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const own = useOwnStudent(search.aluno);
  const studentId = own.self ? own.studentId : search.aluno;
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div>
        <Button asChild variant="ghost" size="sm" className="-ml-3">
          <Link to="/resultados" search={search.aluno ? { aluno: search.aluno } : {}}>
            <ArrowLeft /> Resultados
          </Link>
        </Button>
        <h1 className="font-display text-2xl font-bold">Corridas para revisar</h1>
        <p className="text-sm text-muted-foreground">
          Corridas repetidas, com dados diferentes ou sem treino certo. Sua decisão muda os
          resultados na hora e pode ser desfeita.
        </p>
      </div>
      {own.self && !studentId ? (
        <p className="text-sm text-muted-foreground">
          {own.failed
            ? "Não foi possível carregar seu cadastro. Atualize a página."
            : own.loading
              ? "Carregando…"
              : "Complete seu cadastro de corredor para ver suas corridas."}
        </p>
      ) : (
        <ReviewCenter
          key={studentId ?? "todos"}
          studentId={studentId}
          own={own.self}
          search={search}
          onSearch={(patch) =>
            void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true })
          }
        />
      )}
    </div>
  );
}
