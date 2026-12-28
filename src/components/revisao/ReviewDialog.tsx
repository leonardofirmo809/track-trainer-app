import { useState } from "react";
import { GarminCredit } from "@/components/garmin-credit";
import { RunLinkSection } from "@/components/resultados/RunLinkSection";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { CompletedRun } from "@/lib/completed-run";
import {
  garminDevice,
  runDateLabel,
  runKm,
  runText,
  runTimeLabel,
  runTypeLabel,
} from "@/lib/garmin-activities";
import { KIND_HELP, KIND_LABEL, type ReviewIssue, type ReviewRun } from "@/lib/run-review";
import type { RunChoice } from "@/lib/run-review.functions";
import { paceText } from "@/lib/training-results";
import { cn } from "@/lib/utils";
import { useDecide } from "./use-run-review";

type Side = Omit<CompletedRun, "id"> & { planned?: string | null };
const clock = (seconds: number) =>
  [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), seconds % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":")
    .replace(/^00:/, "");
const kmText = (meters: number) =>
  `${(meters / 1000).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} km`;

/** As linhas da comparação; a que ninguém tem não aparece. */
const ROWS: [string, (r: Side) => string | null][] = [
  ["Dia", (r) => runDateLabel(r.date)],
  ["Início", (r) => (r.startedAt ? runTimeLabel(r.startedAt, r.utcOffset) : null)],
  ["Distância", (r) => (r.distanceMeters ? kmText(r.distanceMeters) : null)],
  ["Tempo", (r) => clock(r.durationSeconds)],
  ["Ritmo médio", (r) => (r.distanceMeters ? paceText(r.durationSeconds, r.distanceMeters) : null)],
  ["Batimentos", (r) => (r.avgHeartRate ? `${r.avgHeartRate} bpm` : null)],
  ["Tipo", (r) => (r.type ? runTypeLabel(r.type) : null)],
  ["Origem", (r) => (r.manual ? "Digitada ou editada à mão" : "Gravada no relógio")],
  ["Aparelho", (r) => (r.device ? garminDevice(r.device) : null)],
  ["Treino", (r) => r.planned ?? null],
];

function Compare({
  sides,
  names,
  now,
  action,
}: {
  sides: Side[];
  names: string[];
  /** Coluna que conta nos resultados enquanto ninguém decide. */
  now?: number;
  action?: (index: number) => React.ReactNode;
}) {
  const rows = ROWS.map(([label, value]) => [label, sides.map(value)] as const).filter(
    ([, values]) => values.some((v) => v !== null),
  );
  return (
    <div className="overflow-x-auto rounded-md border">
      <table className="w-full table-fixed text-sm tabular-nums" data-comparacao>
        <thead>
          <tr className="border-b bg-muted/40 align-top">
            <td className="w-20 sm:w-28" />
            {names.map((name, i) => (
              <th key={i} scope="col" className="min-w-28 p-2 text-left font-semibold">
                {name}
                {now === i && (
                  <span className="block text-xs font-normal text-muted-foreground">
                    Conta por enquanto
                  </span>
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, values]) => {
            const differs = new Set(values).size > 1;
            return (
              <tr key={label} className="border-b align-top last:border-0">
                <th scope="row" className="p-2 text-left text-xs font-normal text-muted-foreground">
                  {label}
                </th>
                {values.map((v, i) => (
                  <td key={i} className={cn("p-2 break-words", differs && "font-semibold")}>
                    {v ?? "—"}
                  </td>
                ))}
              </tr>
            );
          })}
          {action && (
            <tr>
              <td />
              {sides.map((_, i) => (
                <td key={i} className="p-2">
                  {action(i)}
                </td>
              ))}
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

/** Uma dúvida, com a comparação e o que dá para decidir. */
export function ReviewDialog({
  issue,
  full,
  onClose,
}: {
  issue: ReviewIssue;
  /** false = aluno com treinador: só liga a corrida ao treino. */
  full: boolean;
  onClose: () => void;
}) {
  const { decide } = useDecide();
  const [busy, setBusy] = useState(false);
  /** Decidido: falta só conferir o treino da corrida que ficou. */
  const [kept, setKept] = useState<ReviewRun | null>(null);
  const { studentId, kind, runs, versions } = issue;

  async function save(choices: RunChoice[], message: string, next?: ReviewRun) {
    setBusy(true);
    let ok = true;
    for (const choice of choices) ok = ok && (await decide(studentId, choice, message));
    setBusy(false);
    if (ok && next) setKept(next);
    else onClose();
  }
  const later = () =>
    save(
      kind === "link"
        ? runs.map((r) => ({ kind: "link", decision: "later", runId: r.id }))
        : kind === "versions"
          ? [{ kind: "versions", decision: "later", runId: runs[0].id }]
          : [{ kind: "overlap", decision: "later", runId: runs[0].id, otherId: runs[1].id }],
      "Deixada para depois.",
    );

  const [first] = runs;
  const counts = versions.findIndex(
    ({ run: v }) =>
      v.durationSeconds === first.durationSeconds &&
      v.distanceMeters === first.distanceMeters &&
      v.date === first.date &&
      v.manual === first.manual,
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {kept ? "Confira o treino" : KIND_LABEL[kind]} · {issue.studentName},{" "}
            {runDateLabel(issue.date)}
          </DialogTitle>
          <GarminCredit devices={runs.map((r) => r.device)} />
          <DialogDescription>
            {kept
              ? "A decisão foi salva e os resultados já mudaram. Se precisar, troque o treino desta corrida."
              : KIND_HELP[kind]}
          </DialogDescription>
        </DialogHeader>

        {kept ? (
          <>
            <RunLinkSection studentId={studentId} run={kept} />
            <DialogFooter>
              <Button onClick={onClose}>Concluir</Button>
            </DialogFooter>
          </>
        ) : (
          <>
            {kind === "versions" ? (
              <Compare
                sides={versions.map((v) => v.run)}
                names={versions.map((_, i) => `Versão ${i + 1}`)}
                now={counts}
                action={
                  full
                    ? (i) => (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-auto min-h-9 w-full whitespace-normal"
                          disabled={busy}
                          onClick={() =>
                            void save(
                              [
                                {
                                  kind: "versions",
                                  decision: "version",
                                  runId: first.id,
                                  versionId: versions[i].id,
                                },
                              ],
                              "Versão escolhida.",
                              { ...first, ...versions[i].run },
                            )
                          }
                        >
                          Usar esta
                        </Button>
                      )
                    : undefined
                }
              />
            ) : kind === "link" ? (
              <>
                <p className="text-sm">
                  <span className="text-muted-foreground">
                    {issue.workouts.length === 1 ? "Treino do dia:" : "Treinos do dia:"}
                  </span>{" "}
                  {issue.workouts.join(", ")}
                </p>
                {runs.length > 1 && (
                  <Compare sides={runs} names={runs.map((_, i) => `Corrida ${i + 1}`)} />
                )}
                {runs.map((r, i) => (
                  <div key={r.id} className="space-y-2">
                    <p className="text-sm font-medium">
                      {runs.length > 1 && `Corrida ${i + 1}: `}
                      <span className={cn(runs.length > 1 && "font-normal")}>{runText(r)}</span>
                    </p>
                    <RunLinkSection studentId={studentId} run={r} onDiscarded={onClose} />
                  </div>
                ))}
              </>
            ) : (
              <Compare
                sides={runs}
                names={["Corrida 1", "Corrida 2"]}
                action={
                  full
                    ? (i) => (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-auto min-h-9 w-full whitespace-normal"
                          disabled={busy}
                          onClick={() =>
                            void save(
                              [
                                {
                                  kind: "overlap",
                                  decision: "keep_one",
                                  runId: runs[i].id,
                                  otherId: runs[1 - i].id,
                                },
                              ],
                              `Vale a corrida de ${runs[i].distanceMeters ? runKm(runs[i].distanceMeters!) : clock(runs[i].durationSeconds)}. A outra não conta mais.`,
                              runs[i],
                            )
                          }
                        >
                          Contar só esta
                        </Button>
                      )
                    : undefined
                }
              />
            )}
            {full
              ? kind !== "link" && (
                  <p className="text-xs text-muted-foreground">
                    Nada é apagado: o que não for escolhido fica guardado, e você pode desfazer.
                  </p>
                )
              : kind !== "link" && (
                  <p className="text-sm text-muted-foreground">
                    Seu treinador decide qual vale nos resultados.
                  </p>
                )}
            {(full || kind === "link") && (
              <DialogFooter className="gap-2">
                {issue.state === "open" && (
                  <Button variant="ghost" disabled={busy} onClick={() => void later()}>
                    Resolver depois
                  </Button>
                )}
                {(kind === "duplicate" || kind === "overlap") && (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void save(
                        [
                          {
                            kind: "overlap",
                            decision: "keep_both",
                            runId: runs[0].id,
                            otherId: runs[1].id,
                          },
                        ],
                        "As duas corridas continuam contando.",
                      )
                    }
                  >
                    Manter as duas
                  </Button>
                )}
              </DialogFooter>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
