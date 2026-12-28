import { Link } from "@tanstack/react-router";
import { ChevronRight, MessageCircleQuestion } from "lucide-react";
import { useRunReview } from "./use-run-review";

/** Uma linha discreta que leva à revisão. Some quando não há nada esperando. */
export function ReviewNotice({ studentId }: { studentId?: string }) {
  const { open } = useRunReview(studentId);
  if (open.length === 0) return null;
  const athletes = new Set(open.map((i) => i.studentId)).size;
  return (
    <Link
      to="/resultados/revisar"
      search={studentId ? { aluno: studentId } : {}}
      data-aviso-revisao
      className="flex items-center gap-3 rounded-md border bg-card px-3 py-2.5 text-sm transition hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring"
    >
      <MessageCircleQuestion className="size-4 shrink-0 text-primary" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="font-medium">
          {open.length === 1 ? "1 dúvida" : `${open.length} dúvidas`} sobre corridas
        </span>
        {!studentId && athletes > 1 && (
          <span className="text-muted-foreground"> de {athletes} atletas</span>
        )}
      </span>
      <span className="shrink-0 font-medium text-primary">Revisar</span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
    </Link>
  );
}
