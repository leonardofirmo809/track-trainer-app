import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle2, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { GarminSession, GarminWeek } from "@/components/planilha/GarminExportDialog";
import { getGarminSendInfo, sendWorkoutToGarmin } from "@/lib/garmin.functions";
import {
  garminWorkoutHash,
  garminWorkoutKey,
  nextDateFor,
  planDateFor,
  toGarminWorkout,
  type GarminWorkoutInput,
} from "@/lib/garmin-workout";
import type { TrainingPlanDistance } from "@/lib/training-plan-access";
import type { SavedZone } from "@/lib/planilha-pdf-theme";

export function useGarminSendInfo(studentId: string, enabled: boolean) {
  return useQuery({
    queryKey: ["garmin-send-info", studentId],
    queryFn: () => getGarminSendInfo({ data: { studentId } }),
    enabled: enabled && !!studentId,
  });
}

type SendInfo = Extract<Awaited<ReturnType<typeof getGarminSendInfo>>, { state: "ready" }>;

const getToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
const shortDate = (date: string) => date.split("-").reverse().slice(0, 2).join("/");

export function GarminSendPanel({
  info,
  distance,
  weeks,
  weekIdx,
  planStart,
  studentId,
  zones,
  customized,
}: {
  info: SendInfo;
  distance: TrainingPlanDistance;
  weeks: GarminWeek[];
  weekIdx: number;
  /** Início do plano: data ou instante ISO. */
  planStart: string | null;
  studentId: string;
  zones: SavedZone[] | null;
  customized: boolean;
}) {
  const [dates, setDates] = useState<Record<string, string>>({});
  const qc = useQueryClient();
  // Texto do andamento; null = nada sendo enviado.
  const [progress, setProgress] = useState<string | null>(null);
  // Fechar a tela interrompe o lote depois do treino em andamento.
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
    };
  }, []);

  if (customized)
    return (
      <p role="alert" className="text-sm text-muted-foreground">
        Esta planilha foi personalizada no Editor avançado, e o envio para o Garmin ainda não inclui
        essa versão.
      </p>
    );

  const paces = (zones ?? []).map((z) => ({
    zone: z.id,
    slowSec: z.paceSlowSec,
    fastSec: z.paceFastSec,
  }));
  const asInput = (session: GarminSession): GarminWorkoutInput => {
    const { code, type, sections } = session.workout as unknown as GarminWorkoutInput;
    return { code, type, sections, paces };
  };
  const statusOf = (session: GarminSession, date: string) => {
    const workout = asInput(session);
    const key = garminWorkoutKey(distance, workout.code);
    const send = info.sends.find((s) => s.date === date && s.key === key);
    if (!send || send.status === "failed") return "new";
    if (send.status !== "sent") return "unconfirmed";
    try {
      return send.hash === garminWorkoutHash(toGarminWorkout(workout)) ? "sent" : "changed";
    } catch {
      // O treino editado ficou sem etapas: não há o que enviar no lugar.
      return "sent";
    }
  };

  const today = getToday();
  const start = planStart ?? today;
  const upcoming = weeks
    .flatMap((w) =>
      w.sessions.map((session) => ({
        session,
        date: planDateFor({ weekNum: w.weekNum, dayCode: session.dayCode }, start, today),
      })),
    )
    .filter(({ date }) => date >= today)
    .sort((a, b) => a.date.localeCompare(b.date));
  const pending = upcoming.filter(({ session, date }) =>
    ["new", "changed"].includes(statusOf(session, date)),
  );

  async function sendAll(items: { session: GarminSession; date: string }[], force = false) {
    let done = 0;
    try {
      for (const { session, date } of items) {
        if (closed.current) break;
        setProgress(items.length > 1 ? `Enviando ${done + 1} de ${items.length}…` : "Enviando…");
        await sendWorkoutToGarmin({
          data: { studentId, date, distance, workout: asInput(session), force },
        });
        done++;
      }
      if (done < items.length)
        toast.warning(`Envio interrompido: ${done} de ${items.length} treinos enviados.`);
      else
        toast.success(
          `${done > 1 ? `${done} treinos enviados` : "Treino enviado"}. ${info.self ? "Sincronize o relógio para receber." : "O atleta recebe ao sincronizar o relógio."}`,
        );
    } catch (e) {
      const reason =
        e instanceof Response
          ? await e.text()
          : e instanceof Error
            ? e.message
            : "Não foi possível enviar. Tente novamente.";
      toast.error(
        items.length > 1 ? `${done} de ${items.length} treinos enviados. ${reason}` : reason,
      );
    } finally {
      await qc.invalidateQueries({ queryKey: ["garmin-send-info", studentId] });
      setProgress(null);
    }
  }

  const week = weeks[weekIdx];
  return (
    <div className="flex flex-col gap-3">
      <div className="space-y-2 rounded-md border bg-muted/40 p-3">
        <p className="text-sm font-medium">Todos os treinos do plano</p>
        <p className="text-xs text-muted-foreground">
          {pending.length > 0
            ? `De ${shortDate(pending[0].date)} a ${shortDate(pending[pending.length - 1].date)}, nas datas da sua planilha.`
            : upcoming.length > 0
              ? "Não há novos treinos para enviar."
              : "Não há treinos de hoje em diante neste ciclo do plano."}
        </p>
        {pending.length > 0 && (
          <Button className="w-full" disabled={progress !== null} onClick={() => sendAll(pending)}>
            <Send className="mr-2 size-4" />
            {progress ??
              (pending.length > 1 ? `Enviar ${pending.length} treinos` : "Enviar 1 treino")}
          </Button>
        )}
        {progress && (
          <p role="status" className="text-xs text-muted-foreground">
            Mantenha esta tela aberta até terminar.
          </p>
        )}
      </div>

      <p className="text-sm text-muted-foreground">Ou envie um treino desta semana:</p>
      {week?.sessions.map((session) => {
        const id = `${week.weekNum}-${session.sessionIdx}`;
        const planned = planDateFor(
          { weekNum: week.weekNum, dayCode: session.dayCode },
          start,
          today,
        );
        const date =
          dates[id] ?? (planned >= today ? planned : nextDateFor(session.dayCode, today));
        const status = statusOf(session, date);
        return (
          <div key={id} className="space-y-2 rounded-md border px-3 py-2.5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-sm font-medium">{session.dayLabel}</p>
                <p className="text-xs text-muted-foreground">{session.workoutType}</p>
              </div>
              {status === "sent" && (
                <span className="flex shrink-0 items-center gap-1 text-xs text-green-600 dark:text-green-400">
                  <CheckCircle2 className="size-3.5" /> Enviado
                </span>
              )}
              {(status === "changed" || status === "unconfirmed") && (
                <span className="shrink-0 text-xs text-amber-600">
                  {status === "changed" ? "Mudou depois do envio" : "Não confirmado"}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Input
                type="date"
                aria-label={`Data do treino de ${session.dayLabel}`}
                min={today}
                value={date}
                disabled={progress !== null}
                onChange={(e) => setDates((prev) => ({ ...prev, [id]: e.target.value }))}
              />
              <Button
                size="sm"
                variant="outline"
                className="shrink-0"
                disabled={progress !== null || !date}
                onClick={() => sendAll([{ session, date }], status !== "new")}
              >
                {status === "new"
                  ? "Enviar"
                  : status === "changed"
                    ? "Atualizar"
                    : "Enviar de novo"}
              </Button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
