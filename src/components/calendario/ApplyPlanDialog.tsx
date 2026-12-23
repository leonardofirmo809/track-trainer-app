import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { nextPlanStart } from "@/lib/plan-phase-release";
import { DAY_LABEL, DAY_ORDER, type DayCode } from "@/lib/planilha-5km-data";
import { phasesOf } from "@/lib/training-calendar";
import {
  applyCalendarPlan,
  getCalendarPlanDefaults,
  previewCalendarPlan,
} from "@/lib/training-calendar.functions";
import { TRAINING_PLAN_DISTANCES, type TrainingPlanDistance } from "@/lib/training-plan-access";
import { errorText, shortDay, workoutName } from "./shared";

type Form = {
  planType: TrainingPlanDistance;
  level: 1 | 2;
  phase: number;
  weekDays: DayCode[];
  start: string;
};
type Preview = Awaited<ReturnType<typeof previewCalendarPlan>>;

export function ApplyPlanDialog({
  studentId,
  today,
  onClose,
  onApplied,
}: {
  studentId: string;
  today: string;
  onClose: () => void;
  onApplied: (start: string) => void;
}) {
  const defaults = useQuery({
    queryKey: ["calendar-plan-defaults", studentId],
    queryFn: () => getCalendarPlanDefaults({ data: { studentId } }),
  });
  const [edited, setEdited] = useState<Form | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);

  const plans = defaults.data?.plans ?? [];
  const onlyReleased = defaults.data?.onlyReleased ?? false;
  const formFor = (planType: TrainingPlanDistance, start: string): Form => {
    const plan = plans.find((p) => p.planType === planType);
    return {
      planType,
      level: plan?.level ?? 1,
      phase: plan?.phase ?? 1,
      weekDays: (plan?.weekDays ?? []) as DayCode[],
      start,
    };
  };
  const form = edited ?? formFor(plans[0]?.planType ?? "5km", nextPlanStart(today));
  const change = (patch: Partial<Form>) => {
    setEdited({ ...form, ...patch });
    setPreview(null);
  };
  const released = plans.find((p) => p.planType === form.planType)?.phase ?? 0;
  const distances = TRAINING_PLAN_DISTANCES.filter(
    (d) => !onlyReleased || plans.some((p) => p.planType === d),
  );

  async function run(action: () => Promise<void>) {
    setBusy(true);
    try {
      await action();
    } catch (e) {
      toast.error(await errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const showPreview = () =>
    run(async () => setPreview(await previewCalendarPlan({ data: { studentId, ...form } })));
  const apply = () =>
    run(async () => {
      const { added, skipped } = await applyCalendarPlan({ data: { studentId, ...form } });
      toast.success(
        `${added} treinos no calendário.${skipped ? ` ${skipped} já estavam aplicados.` : ""}`,
      );
      onApplied(preview?.days[0]?.date ?? form.start);
    });

  const fresh = preview?.days.filter((d) => !d.already) ?? [];
  const busyDays = new Set(fresh.filter((d) => d.busy).map((d) => d.date)).size;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Aplicar planilha</DialogTitle>
          <DialogDescription>
            Os treinos são copiados para o calendário. A planilha original não muda.
          </DialogDescription>
        </DialogHeader>
        {defaults.isPending ? (
          <p className="text-sm text-muted-foreground">Carregando…</p>
        ) : defaults.isError ? (
          <p className="text-sm text-destructive">Não foi possível carregar as planilhas.</p>
        ) : distances.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Crie sua planilha primeiro; depois ela pode vir para o calendário.
          </p>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>Planilha</Label>
                <Select
                  value={form.planType}
                  onValueChange={(v) => change(formFor(v as TrainingPlanDistance, form.start))}
                >
                  <SelectTrigger aria-label="Planilha">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {distances.map((d) => (
                      <SelectItem key={d} value={d}>
                        {d.replace("km", " km")}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Nível</Label>
                <Select
                  value={String(form.level)}
                  onValueChange={(v) => change({ level: v === "2" ? 2 : 1 })}
                >
                  <SelectTrigger aria-label="Nível">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="1">Nível 1</SelectItem>
                    <SelectItem value="2">Nível 2</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Plano (4 semanas)</Label>
                <Select
                  value={String(form.phase)}
                  onValueChange={(v) => change({ phase: Number(v) })}
                >
                  <SelectTrigger aria-label="Plano">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {phasesOf(form.planType)
                      .filter((p) => !onlyReleased || p.phase <= released)
                      .map((p) => (
                        <SelectItem key={p.phase} value={String(p.phase)}>
                          {p.title} · {p.subtitle}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="calendario-inicio">Data de início</Label>
                <Input
                  id="calendario-inicio"
                  type="date"
                  value={form.start}
                  onChange={(e) => e.target.value && change({ start: e.target.value })}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Dias de treino</Label>
              <div className="flex flex-wrap gap-1.5">
                {DAY_ORDER.map((d) => {
                  const on = form.weekDays.includes(d);
                  return (
                    <Button
                      key={d}
                      type="button"
                      size="sm"
                      variant={on ? "default" : "outline"}
                      aria-pressed={on}
                      onClick={() =>
                        change({
                          weekDays: DAY_ORDER.filter((x) =>
                            x === d ? !on : form.weekDays.includes(x),
                          ),
                        })
                      }
                    >
                      {DAY_LABEL[d]}
                    </Button>
                  );
                })}
              </div>
              {form.weekDays.length < 2 && (
                <p className="text-xs text-muted-foreground">
                  Escolha pelo menos 2 dias. Os outros ficam como descanso.
                </p>
              )}
            </div>
            {preview && (
              <div className="space-y-2 rounded-md border p-3 text-sm">
                <p className="font-medium">
                  Prévia: {fresh.length} treinos
                  {fresh.length > 0 &&
                    `, de ${shortDay(fresh[0].date)} a ${shortDay(fresh[fresh.length - 1].date)}`}
                </p>
                {[
                  preview.days.length > fresh.length &&
                    `${preview.days.length - fresh.length} já foram aplicados com este início e não serão repetidos.`,
                  busyDays > 0 &&
                    `${busyDays} ${busyDays === 1 ? "dia já tem" : "dias já têm"} outro treino no calendário. Os dois ficarão no mesmo dia.`,
                  preview.before > 0 &&
                    `${preview.before} da primeira semana cairiam antes da data de início e ficam de fora.`,
                  preview.withoutDay.length > 0 &&
                    `Sem dia disponível e fora do calendário: ${preview.withoutDay.join(", ")}.`,
                  preview.adjusted === "adjusted" &&
                    "Inclui os ajustes já feitos no modelo deste atleta.",
                  preview.adjusted === "advanced" &&
                    "Esta planilha foi mudada no Editor avançado. Aqui entra o modelo sem essas mudanças.",
                ]
                  .filter((t): t is string => !!t)
                  .map((t) => (
                    <p key={t} className="text-xs text-muted-foreground">
                      {t}
                    </p>
                  ))}
                <ul className="max-h-48 space-y-1 overflow-y-auto">
                  {preview.days.map((d) => (
                    <li
                      key={d.source}
                      className={`flex gap-3 text-xs ${d.already ? "text-muted-foreground line-through" : ""}`}
                    >
                      <span className="w-20 shrink-0 text-muted-foreground">
                        {shortDay(d.date)}
                      </span>
                      <span>{workoutName(d.workout)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <DialogFooter>
              <Button variant="outline" onClick={onClose}>
                Cancelar
              </Button>
              {preview ? (
                <Button disabled={busy || fresh.length === 0} onClick={() => void apply()}>
                  {busy ? "Aplicando…" : `Aplicar ${fresh.length} treinos`}
                </Button>
              ) : (
                <Button
                  disabled={busy || form.weekDays.length < 2}
                  onClick={() => void showPreview()}
                >
                  {busy ? "Montando…" : "Ver prévia"}
                </Button>
              )}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
