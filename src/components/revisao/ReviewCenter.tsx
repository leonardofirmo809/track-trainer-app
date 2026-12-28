import { useState } from "react";
import { CheckCircle2, ChevronRight, Undo2 } from "lucide-react";
import { AthletePicker } from "@/components/calendario/AthletePicker";
import { GarminCredit } from "@/components/garmin-credit";
import { badgeVariants } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { runDateLabel, runText } from "@/lib/garmin-activities";
import {
  KIND_LABEL,
  decisionText,
  matchesFilter,
  type ReviewDecision,
  type ReviewIssue,
  type ReviewKind,
} from "@/lib/run-review";
import { ReviewDialog } from "./ReviewDialog";
import { useDecide, useRunReview } from "./use-run-review";

export type ReviewSearch = {
  aluno?: string;
  tipo?: ReviewKind;
  /** Sem valor: as que esperam uma decisão. */
  situacao?: "depois" | "resolvidas";
  de?: string;
  ate?: string;
};
export const REVIEW_KINDS: ReviewKind[] = ["duplicate", "overlap", "versions", "link"];

const when = (iso: string) =>
  new Date(iso).toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "America/Sao_Paulo",
  });

export function ReviewCenter({
  studentId,
  own,
  search,
  onSearch,
}: {
  studentId?: string;
  /** O atleta vendo as próprias corridas. */
  own: boolean;
  search: ReviewSearch;
  onSearch: (patch: ReviewSearch) => void;
}) {
  const review = useRunReview(studentId);
  const [open, setOpen] = useState<ReviewIssue | null>(null);
  const filter = { from: search.de, to: search.ate, tipo: search.tipo };
  const state = search.situacao === "depois" ? "later" : "open";
  const issues = review.issues.filter((i) => i.state === state && matchesFilter(i, filter));
  const decisions = review.decisions.filter((d) =>
    matchesFilter({ date: d.run.date, kind: d.kind }, filter),
  );
  const resolved = search.situacao === "resolvidas";
  const filtered = !!(search.de || search.ate || search.tipo);
  const shown = resolved
    ? decisions.flatMap((d) => [d.run, ...(d.other ? [d.other] : [])])
    : issues.flatMap((i) => i.runs);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {!own && (
          <div className="col-span-2 space-y-1.5 lg:col-span-4">
            <Label>Atleta</Label>
            <div className="flex flex-wrap items-center gap-2">
              <AthletePicker
                value={studentId ?? ""}
                onChange={(aluno) => onSearch({ aluno })}
                empty="Todos os atletas"
              />
              {studentId && (
                <Button variant="ghost" size="sm" onClick={() => onSearch({ aluno: undefined })}>
                  Ver todos
                </Button>
              )}
            </div>
          </div>
        )}
        <div className="space-y-1.5">
          <Label htmlFor="revisar-situacao">Situação</Label>
          <Select
            value={search.situacao ?? "abertas"}
            onValueChange={(v) =>
              onSearch({ situacao: v === "abertas" ? undefined : (v as "depois") })
            }
          >
            <SelectTrigger id="revisar-situacao">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="abertas">Para resolver</SelectItem>
              <SelectItem value="depois">Deixadas para depois</SelectItem>
              <SelectItem value="resolvidas">Resolvidas</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="revisar-tipo">Tipo</Label>
          <Select
            value={search.tipo ?? "todos"}
            onValueChange={(v) => onSearch({ tipo: v === "todos" ? undefined : (v as ReviewKind) })}
          >
            <SelectTrigger id="revisar-tipo">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="todos">Todos</SelectItem>
              {REVIEW_KINDS.map((k) => (
                <SelectItem key={k} value={k}>
                  {KIND_LABEL[k]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="revisar-de">De</Label>
          <Input
            id="revisar-de"
            type="date"
            value={search.de ?? ""}
            max={search.ate}
            onChange={(e) => onSearch({ de: e.target.value || undefined })}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="revisar-ate">Até</Label>
          <Input
            id="revisar-ate"
            type="date"
            value={search.ate ?? ""}
            min={search.de}
            onChange={(e) => onSearch({ ate: e.target.value || undefined })}
          />
        </div>
      </div>

      {review.isPending ? (
        <p className="text-sm text-muted-foreground">Carregando…</p>
      ) : review.isError ? (
        <p role="alert" className="text-sm text-destructive">
          Não foi possível carregar as corridas para revisar. Atualize a página.
        </p>
      ) : (
        <>
          {review.incomplete && !resolved && (
            <p role="alert" className="text-sm text-destructive">
              Não foi possível conferir os treinos de todos os atletas. Atualize a página.
            </p>
          )}
          {(resolved ? decisions.length : issues.length) > 0 ? (
            <Card>
              <CardContent className="p-4">
                <GarminCredit devices={shown.map((r) => r.device)} />
                <ul className="divide-y">
                  {resolved
                    ? decisions.map((d) => (
                        <DecisionRow key={d.id} decision={d} own={own} full={review.full} />
                      ))
                    : issues.map((i) => (
                        <IssueRow key={i.key} issue={i} own={own} onOpen={() => setOpen(i)} />
                      ))}
                </ul>
              </CardContent>
            </Card>
          ) : (
            !review.searching && (
              <div className="flex items-center gap-3 rounded-md border p-4 text-sm">
                <CheckCircle2
                  className="size-5 shrink-0 text-green-700 dark:text-green-400"
                  aria-hidden
                />
                {filtered
                  ? "Nada com esses filtros."
                  : resolved
                    ? "Nenhuma decisão nos últimos 90 dias."
                    : state === "later"
                      ? "Nada deixado para depois."
                      : "Tudo certo. Nenhuma corrida precisa de revisão."}
              </div>
            )
          )}
          {review.searching && !resolved && (
            <p className="text-sm text-muted-foreground">Conferindo os treinos…</p>
          )}
          <p className="text-xs text-muted-foreground">
            Mostra os últimos 90 dias. As dúvidas sobre o treino, as últimas 4 semanas.
          </p>
        </>
      )}
      {open && (
        <ReviewDialog
          key={open.key}
          issue={open}
          full={review.full}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}

function IssueRow({
  issue,
  own,
  onOpen,
}: {
  issue: ReviewIssue;
  own: boolean;
  onOpen: () => void;
}) {
  const lines = issue.kind === "versions" ? issue.versions.map((v) => v.run) : issue.runs;
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        data-duvida={issue.kind}
        className="-mx-2 flex w-[calc(100%+1rem)] items-center gap-3 rounded-md px-2 py-3 text-left text-sm transition hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring"
      >
        <span className="min-w-0 flex-1 space-y-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {!own && <span className="truncate font-medium">{issue.studentName}</span>}
            <span className={own ? "font-medium" : "text-muted-foreground"}>
              {runDateLabel(issue.date)}
            </span>
            <span className={badgeVariants({ variant: "secondary" })}>
              {KIND_LABEL[issue.kind]}
            </span>
          </span>
          {lines.map((r, i) => (
            <span key={i} className="block text-muted-foreground">
              {runText(r)}
            </span>
          ))}
          {issue.workouts.length > 0 && (
            <span className="block text-muted-foreground">
              Previsto: {issue.workouts.join(", ")}
            </span>
          )}
        </span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      </button>
    </li>
  );
}

function DecisionRow({
  decision: d,
  own,
  full,
}: {
  decision: ReviewDecision;
  own: boolean;
  full: boolean;
}) {
  const { undo } = useDecide();
  const [busy, setBusy] = useState(false);
  return (
    <li className="flex flex-wrap items-center gap-3 py-3 text-sm" data-decisao={d.decision}>
      <div className="min-w-0 flex-1 basis-60 space-y-1">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {!own && <span className="font-medium">{d.studentName}</span>}
          <span className="text-muted-foreground">{runDateLabel(d.run.date)}</span>
          <span className={badgeVariants({ variant: "secondary" })}>{KIND_LABEL[d.kind]}</span>
        </p>
        <p className={d.undoneAt ? "text-muted-foreground line-through" : "font-medium"}>
          {decisionText(d)}
        </p>
        <p className="text-muted-foreground">
          {runText(d.run)}
          {d.other && ` (outra: ${runText(d.other)})`}
        </p>
        <p className="text-xs text-muted-foreground">
          {d.mine ? "Você" : (d.by ?? "Treinador anterior")}, {when(d.at)}
          {d.undoneAt && ` · desfeita por ${d.undoneBy ?? "outra pessoa"}, ${when(d.undoneAt)}`}
        </p>
      </div>
      {!d.undoneAt && (full || (d.mine && d.kind === "link")) && (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void undo(d.studentId, d.id).finally(() => setBusy(false));
          }}
        >
          <Undo2 /> Desfazer
        </Button>
      )}
    </li>
  );
}
