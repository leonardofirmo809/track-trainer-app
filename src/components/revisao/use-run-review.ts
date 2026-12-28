import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { mergeIssues } from "@/lib/run-review";
import {
  decideRunReview,
  getLinkReview,
  getRunReview,
  undoRunDecision,
  type RunChoice,
} from "@/lib/run-review.functions";

/** Atletas por pedido; o mesmo limite de getLinkReview. */
const CHUNK = 4;
const text = async (e: unknown) =>
  e instanceof Response ? await e.text() : "Não foi possível salvar. Tente de novo.";

/** Corridas para revisar: de um atleta, ou de todos os da assessoria. */
export function useRunReview(studentId?: string) {
  const main = useQuery({
    queryKey: ["run-review", studentId ?? "todos"],
    queryFn: () => getRunReview({ data: { studentId } }),
    refetchInterval: 300_000,
  });
  const unlinked = main.data?.unlinked ?? [];
  const chunks = Array.from({ length: Math.ceil(unlinked.length / CHUNK) }, (_, i) =>
    unlinked.slice(i * CHUNK, (i + 1) * CHUNK),
  );
  const links = useQueries({
    queries: chunks.map((studentIds) => ({
      queryKey: ["run-review-links", ...studentIds],
      queryFn: () => getLinkReview({ data: { studentIds } }),
      refetchInterval: 300_000,
    })),
  });
  const issues = mergeIssues(
    main.data?.issues ?? [],
    links.flatMap((l) => l.data ?? []),
  );
  return {
    issues,
    open: issues.filter((i) => i.state === "open"),
    decisions: main.data?.decisions ?? [],
    full: main.data?.full ?? false,
    isPending: main.isPending,
    isError: main.isError,
    /** Ainda procurando treinos em dúvida, ou uma das buscas falhou. */
    searching: links.some((l) => l.isPending),
    incomplete: links.some((l) => l.isError),
  };
}

/** Tudo o que muda quando uma corrida deixa de contar, troca de versão ou de treino. */
export function useRefreshRuns() {
  const qc = useQueryClient();
  return (studentId: string) => {
    for (const key of ["run-link", "run-details", "calendar", "training-results", "garmin-runs"])
      void qc.invalidateQueries({ queryKey: [key, studentId] });
    for (const key of ["run-review", "run-review-links", "recent-student-runs"])
      void qc.invalidateQueries({ queryKey: [key] });
  };
}

export function useDecide() {
  const refresh = useRefreshRuns();

  async function undo(studentId: string, id: number) {
    try {
      const { partial } = await undoRunDecision({ data: { studentId, id } });
      if (partial)
        toast.warning(
          "Decisão desfeita, mas o treino já é de outra corrida. Confira o treino desta.",
        );
      else toast.success("Decisão desfeita.");
    } catch (e) {
      toast.error(await text(e));
    } finally {
      refresh(studentId);
    }
  }

  /** Aviso com "Desfazer", usado também por quem troca o treino de uma corrida. */
  const done = (studentId: string, id: number, message: string) =>
    toast.success(message, {
      action: { label: "Desfazer", onClick: () => void undo(studentId, id) },
      duration: 10_000,
    });

  async function decide(studentId: string, choice: RunChoice, message: string) {
    try {
      const { id } = await decideRunReview({ data: { studentId, choice } });
      done(studentId, id, message);
      return true;
    } catch (e) {
      toast.error(await text(e));
      return false;
    } finally {
      refresh(studentId);
    }
  }
  return { decide, undo, done };
}
