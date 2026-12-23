import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { errorText } from "@/lib/error-text";
import { runDateLabel } from "@/lib/garmin-activities";
import { getGarminRuns } from "@/lib/garmin.functions";
import {
  ADVANCE_WINDOW_DAYS,
  addDays,
  advanceable,
  planDay,
  planMoves,
  runWithoutWorkout,
  todayInBrazil,
  undoableMoves,
  type PlanMove,
} from "@/lib/plan-moves";
import { releasedPhase } from "@/lib/plan-phase-release";
import { advanceWorkout, syncMyGarminDays } from "@/lib/plan-moves.functions";
import type { TrainingPlanDistance } from "@/lib/training-plan-access";
import type { WeekPlan } from "@/lib/training-session-types";

const GARMIN_TEXT = {
  none: "",
  moved: " No Garmin também: sincronize o relógio.",
  resend: " Ele saiu do Garmin: envie de novo pela planilha.",
  kept: " No Garmin não foi possível mudar: confira o calendário do Garmin Connect.",
} as const;

const REFUSED_KEY = "8020:corridas-sem-treino";
function readRefused(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(REFUSED_KEY) ?? "[]");
    return Array.isArray(value) ? value : [];
  } catch {
    return []; // no servidor, ou armazenamento bloqueado
  }
}

/** Na página inicial do atleta: adiantar um treino para um dia livre, ou desfazer. */
export function AdvanceWorkout({
  studentId,
  planType,
  payload,
  start,
  weeks,
  coached,
}: {
  studentId: string;
  planType: TrainingPlanDistance;
  payload: unknown;
  start: string;
  weeks: WeekPlan[];
  coached: boolean;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const today = todayInBrazil();
  const moves = planMoves(payload, planType);
  const items = advanceable(weeks, start, moves, today).filter((i) => i.options.length > 0);
  const undoable = undoableMoves(weeks, start, moves, today);

  // Datas que o atleta mudou no Garmin Connect.
  const garminDays = useQuery({
    queryKey: ["garmin-days", studentId],
    queryFn: () => syncMyGarminDays(),
    staleTime: 10 * 60_000,
    retry: false,
  });
  const changed = garminDays.data?.changed;
  const syncedAt = garminDays.dataUpdatedAt;
  useEffect(() => {
    if (!changed) return;
    void qc.invalidateQueries({ queryKey: ["runner-overview"] });
    void qc.invalidateQueries({ queryKey: [`planilha-${planType}`, studentId] });
  }, [changed, syncedAt, qc, planType, studentId]);

  // Fez o treino direto no relógio, sem mudar a data.
  const runs = useQuery({
    queryKey: ["garmin-runs", studentId],
    queryFn: () => getGarminRuns({ data: { studentId } }),
  }).data;
  const [refused, setRefused] = useState(readRefused);
  const match = runWithoutWorkout(
    { weeks, start, moves, today, phase: releasedPhase(payload, planType) },
    runs?.state === "ready"
      ? runs.runs.map((r) => r.date).filter((date) => !refused.includes(date))
      : [],
  );
  const refuse = (date: string) => {
    const next = [...refused, date].slice(-10);
    setRefused(next);
    localStorage.setItem(REFUSED_KEY, JSON.stringify(next));
  };
  const dayText = (date: string) =>
    date === today
      ? "Hoje"
      : date === addDays(today, 1)
        ? `Amanhã, ${runDateLabel(date)}`
        : runDateLabel(date);

  async function move(from: string, to: string) {
    setSaving(true);
    try {
      const { garmin } = await advanceWorkout({ data: { studentId, planType, from, to } });
      const text = `Treino marcado para ${runDateLabel(to)}.${GARMIN_TEXT[garmin]}`;
      if (garmin === "none" || garmin === "moved") toast.success(text);
      else toast.warning(text);
      setOpen(false);
    } catch (e) {
      toast.error(await errorText(e, "Não foi possível mudar o treino."));
    } finally {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["runner-overview"] }),
        qc.invalidateQueries({ queryKey: [`planilha-${planType}`, studentId] }),
        qc.invalidateQueries({ queryKey: ["garmin-send-info", studentId] }),
      ]);
      setSaving(false);
    }
  }

  return (
    <div className="space-y-2">
      {match && (
        <div className="space-y-2 rounded-md border border-primary/40 bg-primary/5 px-3 py-2 text-sm">
          <p>
            Você correu {match.date === today ? "hoje" : `em ${runDateLabel(match.date)}`}. Foi o
            treino <strong>{match.item.session.name}</strong>, marcado para{" "}
            {runDateLabel(match.item.date)}?
          </p>
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={saving}
              onClick={() => void move(match.item.from, match.date)}
            >
              Foi esse
            </Button>
            <Button size="sm" variant="ghost" disabled={saving} onClick={() => refuse(match.date)}>
              Não
            </Button>
          </div>
        </div>
      )}
      {undoable.map((m) => (
        <div
          key={m.from}
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm"
        >
          <span>
            <strong>{planDay(weeks, start, moves, m.to)?.session.name}</strong> adiantado de{" "}
            {runDateLabel(m.from)} para {runDateLabel(m.to)}
          </span>
          <Button
            size="sm"
            variant="ghost"
            disabled={saving}
            onClick={() => void move(m.from, m.from)}
          >
            <Undo2 /> Desfazer
          </Button>
        </div>
      ))}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <Button variant="outline" className="w-full sm:w-auto">
            <CalendarClock /> Adiantar um treino
          </Button>
        </DialogTrigger>
        <DialogContent className="max-h-[85vh] max-w-md overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Adiantar um treino</DialogTitle>
            <DialogDescription>
              Escolha em que dia você vai fazer. Só aparecem os dias sem treino.
              {coached && " Seu treinador vê a mudança na planilha."}
            </DialogDescription>
          </DialogHeader>
          {items.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Nos próximos {ADVANCE_WINDOW_DAYS} dias não há dia livre antes de nenhum treino.
            </p>
          ) : (
            <ul className="divide-y">
              {items.map((item) => (
                <li key={item.from} className="space-y-2 py-3">
                  <p className="text-sm">
                    <strong>{item.session.name}</strong>{" "}
                    <span className="text-muted-foreground">
                      · {item.session.code} · {runDateLabel(item.date)}
                    </span>
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {item.options.map((date) => (
                      <Button
                        key={date}
                        size="sm"
                        variant="outline"
                        disabled={saving}
                        onClick={() => void move(item.from, date)}
                      >
                        {dayText(date)}
                      </Button>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Na planilha, para o atleta e o treinador: a grade mostra o prescrito. */
export function MovedWorkoutsNote({ moves }: { moves: PlanMove[] }) {
  const recent = moves
    .filter((m) => m.from >= addDays(todayInBrazil(), -7))
    .sort((a, b) => a.from.localeCompare(b.from));
  if (recent.length === 0) return null;
  return (
    <p className="rounded-md border bg-muted/40 p-3 text-sm">
      <strong>Adiantado pelo atleta:</strong>{" "}
      {recent
        .map((m) => `${m.code}, de ${runDateLabel(m.from)} para ${runDateLabel(m.to)}`)
        .join("; ")}
      .
    </p>
  );
}
