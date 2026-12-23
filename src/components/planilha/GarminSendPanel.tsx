import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle2, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { GarminSession } from "@/components/planilha/GarminExportDialog";
import { getGarminStatus, sendWorkoutToGarmin } from "@/lib/garmin.functions";
import { nextDateFor, type GarminWorkoutInput } from "@/lib/garmin-workout";
import type { SavedZone } from "@/lib/planilha-pdf-theme";

/** Só o próprio atleta, conectado e com o envio de treinos autorizado. */
export function useCanSendToGarmin(studentId: string, enabled: boolean): boolean {
  const { data } = useQuery({
    queryKey: ["garmin-status"],
    queryFn: () => getGarminStatus(),
    staleTime: 30_000,
    enabled: enabled && !!studentId,
  });
  return (
    !!data?.available &&
    data.connected &&
    data.studentId === studentId &&
    data.activePurposes.includes("workouts")
  );
}

const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });

export function GarminSendPanel({
  sessions,
  studentId,
  zones,
  customized,
}: {
  sessions: GarminSession[];
  studentId: string;
  zones: SavedZone[] | null;
  customized: boolean;
}) {
  const [dates, setDates] = useState<Record<number, string>>({});
  const [sent, setSent] = useState<Record<number, string>>({});
  const [sending, setSending] = useState<number | null>(null);

  if (customized)
    return (
      <p role="alert" className="text-sm text-muted-foreground">
        Esta planilha foi personalizada no Editor avançado, e o envio para o Garmin ainda não inclui
        essa versão.
      </p>
    );

  async function send(session: GarminSession, date: string) {
    setSending(session.sessionIdx);
    try {
      const { code, type, sections } = session.workout as unknown as GarminWorkoutInput;
      const paces = (zones ?? []).map((z) => ({
        zone: z.id,
        slowSec: z.paceSlowSec,
        fastSec: z.paceFastSec,
      }));
      await sendWorkoutToGarmin({
        data: { studentId, date, workout: { code, type, sections, paces } },
      });
      setSent((prev) => ({ ...prev, [session.sessionIdx]: date }));
      toast.success("Treino enviado. Sincronize o relógio para recebê-lo.");
    } catch (e) {
      toast.error(
        e instanceof Response
          ? await e.text()
          : e instanceof Error
            ? e.message
            : "Não foi possível enviar. Tente novamente.",
      );
    } finally {
      setSending(null);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-muted-foreground">Confira a data e envie o treino:</p>
      {sessions.map((session) => {
        const id = session.sessionIdx;
        const date = dates[id] ?? nextDateFor(session.dayCode, today());
        return (
          <div key={id} className="space-y-2 rounded-md border px-3 py-2.5">
            <div>
              <p className="text-sm font-medium">{session.dayLabel}</p>
              <p className="text-xs text-muted-foreground">{session.workoutType}</p>
            </div>
            <div className="flex items-center gap-2">
              <Input
                type="date"
                aria-label={`Data do treino de ${session.dayLabel}`}
                min={today()}
                value={date}
                disabled={sending !== null}
                onChange={(e) => setDates((prev) => ({ ...prev, [id]: e.target.value }))}
              />
              {sent[id] === date ? (
                <span className="flex shrink-0 items-center gap-1 text-sm text-green-600 dark:text-green-400">
                  <CheckCircle2 className="size-4" /> Enviado
                </span>
              ) : (
                <Button
                  size="sm"
                  className="shrink-0"
                  disabled={sending !== null || !date}
                  onClick={() => send(session, date)}
                >
                  <Send className="mr-1 size-3.5" /> {sending === id ? "Enviando…" : "Enviar"}
                </Button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
