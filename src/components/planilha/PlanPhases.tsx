import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Lock } from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { TabsList, TabsTrigger } from "@/components/ui/tabs";
import { errorText } from "@/lib/error-text";
import { completePlanPhase } from "@/lib/plan-phase.functions";
import type { TrainingPlanDistance } from "@/lib/training-plan-access";

/** Abas dos planos: as ainda não liberadas aparecem trancadas. */
export function PlanPhaseTabs({ count, released }: { count: number; released: number }) {
  return (
    <TabsList className="h-auto flex-wrap">
      {Array.from({ length: count }, (_, i) => i + 1).map((p) => (
        <TabsTrigger key={p} value={String(p)} disabled={p > released}>
          {p > released && <Lock className="mr-1 size-3" aria-label="Bloqueado" />}Plano {p}
        </TabsTrigger>
      ))}
    </TabsList>
  );
}

/** Explica quem libera o próximo plano e, para quem treina sozinho, conclui o atual. */
export function PlanPhaseRelease({
  isAthlete,
  coached,
  studentId,
  planType,
  phase,
  released,
  count,
}: {
  isAthlete: boolean;
  coached: boolean;
  studentId: string;
  planType: TrainingPlanDistance;
  /** Plano que está na tela. */
  phase: number;
  released: number;
  count: number;
}) {
  const qc = useQueryClient();
  const [saving, setSaving] = useState(false);
  const note = "text-sm text-muted-foreground";

  if (!isAthlete)
    return (
      <p className={note}>
        O aluno vê até o plano selecionado aqui. Ao liberar o próximo, ajuste também a data de
        início.
      </p>
    );
  if (phase !== released)
    return <p className={note}>Você já concluiu este plano. O atual é o Plano {released}.</p>;
  if (coached)
    return released < count ? <p className={note}>Seu treinador libera o próximo plano.</p> : null;
  if (released >= count)
    return (
      <p className={note}>
        Este é o último plano. Quando terminar,{" "}
        <Link to="/corredor/planilha/nova" className="text-primary hover:underline">
          monte uma nova planilha
        </Link>
        .
      </p>
    );

  async function complete() {
    setSaving(true);
    try {
      const { phase: next, startDate } = await completePlanPhase({
        data: { studentId, planType, phase: released },
      });
      await Promise.all([
        qc.invalidateQueries({ queryKey: [`planilha-${planType}`, studentId] }),
        qc.invalidateQueries({ queryKey: ["runner-overview"] }),
      ]);
      toast.success(
        `Plano ${next} liberado. Ele começa em ${startDate.slice(8)}/${startDate.slice(5, 7)}.`,
      );
    } catch (e) {
      toast.error(await errorText(e, "Não foi possível abrir o próximo plano."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-3 rounded-md border bg-muted/40 p-3 text-sm">
      <span className="min-w-0 flex-1 basis-52">
        Terminou as 4 semanas? Conclua o Plano {released} para liberar o Plano {released + 1}.
      </span>
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button size="sm" disabled={saving}>
            {saving ? "Liberando…" : "Concluí este plano"}
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Concluir o Plano {released}?</AlertDialogTitle>
            <AlertDialogDescription>
              O Plano {released + 1} passa a ser o atual e começa na segunda-feira. Você ainda pode
              ver o Plano {released}, mas não dá para voltar a ele.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Ainda não</AlertDialogCancel>
            <AlertDialogAction onClick={complete}>Concluir</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
