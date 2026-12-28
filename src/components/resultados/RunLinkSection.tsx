import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { useDecide, useRefreshRuns } from "@/components/revisao/use-run-review";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { CompletedRun } from "@/lib/completed-run";
import { runDateLabel, runKm } from "@/lib/garmin-activities";
import { hoursText, paceText } from "@/lib/training-results";
import { getRunLink, setRunLink } from "@/lib/training-results.functions";

type Volume = { minutes: number | null; meters: number | null };
const volumeText = (v: Volume) =>
  [v.minutes ? hoursText(v.minutes * 60) : null, v.meters ? runKm(v.meters) : null]
    .filter(Boolean)
    .join(" · ");

/** Também usado pelo painel, para as zonas previstas. */
export const useRunLink = (studentId: string, runId: string) =>
  useQuery({
    queryKey: ["run-link", studentId, runId],
    queryFn: () => getRunLink({ data: { studentId, runId } }),
  });

const PACE_VERDICT = {
  on: "Ritmo médio dentro do previsto.",
  faster: "Ritmo médio mais rápido que o previsto.",
  slower: "Ritmo médio mais lento que o previsto.",
};

/** O treino previsto desta corrida, com a comparação e a troca do vínculo. */
export function RunLinkSection({
  studentId,
  run,
  onDiscarded,
}: {
  studentId: string;
  run: CompletedRun;
  /** Com isto, quem pode tem também a opção de não contar a corrida. */
  onDiscarded?: () => void;
}) {
  const refresh = useRefreshRuns();
  const { decide, done } = useDecide();
  const { data, isPending, isError } = useRunLink(studentId, run.id);
  const [changing, setChanging] = useState(false);
  const [choice, setChoice] = useState("");
  const [busy, setBusy] = useState(false);

  async function save(ref: string | null) {
    setBusy(true);
    try {
      const { id } = await setRunLink({ data: { studentId, runId: run.id, ref } });
      done(studentId, id, ref ? "Corrida ligada ao treino." : "Marcada como atividade extra.");
      setChanging(false);
      setChoice("");
    } catch (e) {
      toast.error(
        e instanceof Response ? await e.text() : "Não foi possível salvar. Tente de novo.",
      );
    } finally {
      setBusy(false);
      refresh(studentId);
    }
  }
  async function discard() {
    setBusy(true);
    const ok = await decide(
      studentId,
      { kind: "run", decision: "discard", runId: run.id },
      "A corrida não conta mais nos resultados.",
    );
    setBusy(false);
    if (ok) onDiscarded?.();
  }

  if (isPending) return null;
  if (isError)
    return (
      <p role="alert" className="text-sm text-destructive">
        Não foi possível carregar o treino previsto desta corrida.
      </p>
    );
  const { linked, options, ref } = data;
  const others = options.filter((o) => o.ref !== linked?.ref);
  const choosing = changing || ref === null;
  const rows: [string, string | null, string | null][] = linked
    ? [
        [
          "Tempo",
          linked.minutes ? hoursText(linked.minutes * 60) : null,
          hoursText(run.durationSeconds),
        ],
        [
          "Distância",
          linked.meters ? runKm(linked.meters) : null,
          run.distanceMeters ? runKm(run.distanceMeters) : null,
        ],
        [
          "Ritmo médio",
          linked.pace && paceText(linked.pace.planned, 1000),
          run.distanceMeters ? paceText(run.durationSeconds, run.distanceMeters) : null,
        ],
      ]
    : [];
  return (
    <section className="min-w-0 space-y-2 rounded-md border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">
          {linked
            ? `${linked.name}${linked.date === run.date ? "" : `, previsto para ${runDateLabel(linked.date)}`}`
            : ref === "none"
              ? "Atividade extra"
              : ref === "elsewhere"
                ? "Ligada a um treino de outra data"
                : "De qual treino é esta corrida?"}
        </h3>
        {ref !== null && (
          <Button size="sm" variant="ghost" onClick={() => setChanging(!changing)}>
            {changing ? "Cancelar" : linked ? "Trocar treino" : "Ligar a um treino"}
          </Button>
        )}
      </div>
      {linked && (
        <>
          <table className="w-full max-w-sm tabular-nums">
            <thead className="text-xs text-muted-foreground">
              <tr>
                <th />
                <th className="text-right font-normal">Previsto</th>
                <th className="text-right font-normal">Realizado</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(([label, planned, done]) => (
                <tr key={label}>
                  <th className="text-left font-normal text-muted-foreground">{label}</th>
                  <td className="text-right">{planned ?? "—"}</td>
                  <td className="text-right font-medium">{done ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {linked.percent !== null && (
            <p>
              <strong>{linked.percent}%</strong> do previsto.{" "}
              <span className="text-muted-foreground">
                Conta como feito a partir de {data.donePercent}%.
              </span>
            </p>
          )}
          {linked.pace && <p>{PACE_VERDICT[linked.pace.verdict]}</p>}
        </>
      )}
      {choosing && (
        <div className="space-y-2">
          {others.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              <Select value={choice} onValueChange={setChoice}>
                <SelectTrigger className="min-w-0 flex-1 basis-56" aria-label="Treino previsto">
                  <SelectValue placeholder="Escolha o treino" />
                </SelectTrigger>
                <SelectContent>
                  {others.map((o) => (
                    <SelectItem key={o.ref} value={o.ref}>
                      {[runDateLabel(o.date), o.name, volumeText(o)].filter(Boolean).join(" · ")}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button disabled={!choice || busy} onClick={() => void save(choice)}>
                Ligar
              </Button>
            </div>
          ) : (
            <p className="text-muted-foreground">
              Nenhum treino previsto livre nos 7 dias antes ou depois desta corrida.
            </p>
          )}
          {ref !== "none" && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void save(null)}>
              Não é de nenhum treino previsto
            </Button>
          )}
        </div>
      )}
      {onDiscarded && data.mayDiscard && (
        <Button
          size="sm"
          variant="ghost"
          className="-ml-3 text-muted-foreground"
          disabled={busy}
          onClick={() => void discard()}
        >
          Não contar esta corrida
        </Button>
      )}
    </section>
  );
}
