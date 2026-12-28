import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  pointerWithin,
  rectIntersection,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragOverEvent,
} from "@dnd-kit/core";
import {
  BookOpen,
  CalendarPlus,
  ChevronLeft,
  ChevronRight,
  MessageCircleQuestion,
  Moon,
  Plus,
} from "lucide-react";
import { toast } from "sonner";
import { WorkoutEditorDialog } from "@/components/planilha/PlanilhaCustomizerSheet";
import { GarminCredit } from "@/components/garmin-credit";
import { RunDetailsDialog } from "@/components/resultados/RunDetailsDialog";
import { ReviewNotice } from "@/components/revisao/ReviewNotice";
import { useRunReview } from "@/components/revisao/use-run-review";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { addDays, todayInBrazil } from "@/lib/plan-moves";
import type { Workout } from "@/lib/planilha-5km-data";
import {
  WORKOUT_TYPE_NAMES,
  athleteMayMove,
  calendarWorkoutSchema,
  mondayOf,
  segmentsOf,
  shiftView,
  sortEntries,
  visibleWeeks,
  weekDates,
  type CalendarEntry,
} from "@/lib/training-calendar";
import {
  completeCalendarWorkout,
  copyCalendarWorkout,
  deleteCalendarWorkout,
  deleteFromCalendarLibrary,
  getTrainingCalendar,
  listCalendarLibrary,
  moveCalendarWorkout,
  saveCalendarWorkout,
  saveToCalendarLibrary,
  sendCalendarWorkout,
} from "@/lib/training-calendar.functions";
import { DEFAULT_CRITERIA, outcomeOf, weekTotals, type LinkedRun } from "@/lib/training-match";
import { cn } from "@/lib/utils";
import { ApplyPlanDialog } from "./ApplyPlanDialog";
import { WeekSummary } from "./WeekSummary";
import { RunCard, WorkoutCard, WorkoutCardBody } from "./WorkoutCard";
import {
  GARMIN_LABEL,
  StepsChart,
  dayText,
  errorText,
  kmText,
  minutesText,
  shortDay,
  stepLines,
  workoutName,
  type CalendarData,
} from "./shared";

export type CalendarView = "semana" | "mes";

type Open =
  | {
      kind: "view" | "edit" | "move" | "copy" | "library" | "delete" | "resend";
      entry: CalendarEntry;
    }
  | { kind: "run"; run: LinkedRun }
  | { kind: "new" | "fromLibrary"; date: string }
  | { kind: "apply" };

const BLANK: Workout = {
  code: "",
  defaultDay: "QUA",
  type: "Base aeróbia",
  zones: ["Z2"],
  sections: [{ name: "main", items: [{ kind: "single", value: 30, unit: "min", zone: "Z2" }] }],
};

// Com o ponteiro, vale o que está embaixo dele; pelo teclado, o que o card cobre.
const collision: CollisionDetection = (args) => {
  const hits = args.pointerCoordinates ? pointerWithin(args) : rectIntersection(args);
  const cards = hits.filter((h) => String(h.id).startsWith("antes:"));
  return cards.length ? cards : hits;
};

export function TrainingCalendar({
  studentId,
  date,
  view,
  onNavigate,
}: {
  studentId: string;
  date: string;
  view: CalendarView;
  onNavigate: (to: { date?: string; view?: CalendarView }) => void;
}) {
  const qc = useQueryClient();
  const today = todayInBrazil();
  const weeks = visibleWeeks(date, view);
  const from = weeks[0];
  const to = addDays(weeks[weeks.length - 1], 6);
  const key = ["calendar", studentId, from, to];
  const [open, setOpen] = useState<Open | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState<CalendarEntry | null>(null);
  const query = useQuery({
    queryKey: key,
    queryFn: () => getTrainingCalendar({ data: { studentId, from, to } }),
    // Ao mudar de mês o anterior fica até o novo chegar; nunca o de outro atleta.
    // Uma corrida nova aparece sem recarregar a página; nunca no meio de uma mudança.
    refetchInterval: () => (dragging || busy ? false : 120_000),
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[1] === studentId ? prev : undefined),
  });
  const data = query.data;
  const review = useRunReview(studentId);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 300, tolerance: 8 } }),
    useSensor(KeyboardSensor, {
      keyboardCodes: { start: ["Space"], cancel: ["Escape"], end: ["Space"] },
    }),
  );
  // Segurar o treino sobre as setas troca de semana ou mês sem soltar.
  const turnTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(turnTimer.current), []);

  const refresh = () => qc.invalidateQueries({ queryKey: ["calendar", studentId] });
  const full = data?.mode === "full";
  const entries = data?.entries ?? [];
  const runs = data?.runs ?? [];
  const ftp = data?.ftp ?? 0;
  const since = data?.receivingSince ?? null;
  const criteria = data?.criteria ?? DEFAULT_CRITERIA;
  const outcome = (e: CalendarEntry) => outcomeOf(e, runs, today, since, criteria);
  const visible = (d: { date: string }) => d.date >= from && d.date <= to;
  const planWeeks = new Set(
    entries.filter((e) => e.source === "plan" && visible(e)).map((e) => mondayOf(e.date)),
  );
  /** Dia livre numa semana com treinos previstos. */
  const isRest = (day: string) => {
    const week = entries.filter((e) => e.source !== "past" && mondayOf(e.date) === mondayOf(day));
    return week.length > 1 && !week.some((e) => e.date === day);
  };

  async function run(action: () => Promise<void>, close = true) {
    setBusy(true);
    try {
      await action();
      if (close) setOpen(null);
    } catch (e) {
      toast.error(await errorText(e));
    } finally {
      setBusy(false);
      void refresh();
    }
  }

  /** Move na tela na hora; se o servidor recusar, volta como estava. */
  async function move(entry: CalendarEntry, day: string, before: string | null, undoing = false) {
    const cached = qc.getQueriesData<CalendarData>({ queryKey: ["calendar", studentId] });
    const known = new Map(
      cached.flatMap(([, d]) => d?.entries ?? []).map((e) => [e.id, e] as const),
    );
    const sameDay = (d: string) =>
      sortEntries([...known.values()].filter((e) => e.date === d && e.source === "calendar")).map(
        (e) => e.id,
      );
    const oldOrder = sameDay(entry.date);
    const order = sameDay(day).filter((id) => id !== entry.id);
    const at = before ? order.indexOf(before) : -1;
    order.splice(at < 0 ? order.length : at, 0, entry.id);
    if (day === entry.date && order.join() === oldOrder.join()) return;

    await qc.cancelQueries({ queryKey: ["calendar", studentId] });
    const place = (e: CalendarEntry): CalendarEntry => {
      const moved = e.id === entry.id ? { ...entry, date: day } : e;
      const n = order.indexOf(e.id);
      return moved.date === day && n >= 0 ? { ...moved, position: n + 1 } : moved;
    };
    for (const [k, d] of cached) {
      if (!d) continue;
      const [, , first, last] = k as [string, string, string, string];
      const others = d.entries.filter((e) => e.id !== entry.id).map(place);
      const inside = day >= first && day <= last;
      qc.setQueryData<CalendarData>(k, {
        ...d,
        entries: sortEntries(inside ? [...others, place(entry)] : others),
      });
    }
    try {
      const result = await moveCalendarWorkout({
        data: { studentId, id: entry.id, seen: entry.seen, date: day, order },
      });
      const now = { ...entry, date: day, seen: result.seen };
      const next = oldOrder[oldOrder.indexOf(entry.id) + 1] ?? null;
      const undo = undoing
        ? undefined
        : { label: "Desfazer", onClick: () => void move(now, entry.date, next, true) };
      if (result.garmin === "failed")
        toast.warning(
          "O treino mudou de dia no calendário, mas não no Garmin. Use “Sincronizar com o Garmin” no menu dele.",
          { action: undo, duration: 10_000 },
        );
      else
        toast.success(
          undoing
            ? "Movimentação desfeita."
            : `${workoutName(entry.workout)}: ${shortDay(day)}.${result.garmin === "synced" ? " Garmin atualizado." : ""}`,
          { action: undo, duration: 10_000 },
        );
    } catch (e) {
      for (const [k, d] of cached) qc.setQueryData(k, d);
      toast.error(`O treino voltou para ${shortDay(entry.date)}. ${await errorText(e)}`);
    }
    void refresh();
  }

  function onDragOver({ over }: DragOverEvent) {
    clearTimeout(turnTimer.current);
    const step = over?.id === "anterior" ? -1 : over?.id === "proximo" ? 1 : null;
    if (step)
      turnTimer.current = setTimeout(() => onNavigate({ date: shiftView(date, view, step) }), 700);
  }

  const mayMove = (e: CalendarEntry) =>
    e.source === "calendar" &&
    (full || (data?.self === true && athleteMayMove(e.date, today, today)));

  function menuFor(entry: CalendarEntry): ReactNode {
    const garmin = data?.garmin?.[entry.id];
    const manual = entry.completed;
    const { run: linked, status } = outcome(entry);
    const done = status === "done" || status === "partial";
    const view = (
      <>
        {linked && (
          <DropdownMenuItem onClick={() => setOpen({ kind: "run", run: linked })}>
            Ver a corrida
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={() => setOpen({ kind: "view", entry })}>
          Ver o treino previsto
        </DropdownMenuItem>
      </>
    );
    // Os da planilha são só para leitura aqui.
    if (entry.source !== "calendar") return view;
    return (
      <>
        {view}
        {full && (
          <DropdownMenuItem onClick={() => setOpen({ kind: "edit", entry })}>
            Editar
          </DropdownMenuItem>
        )}
        {mayMove(entry) && (
          <DropdownMenuItem onClick={() => setOpen({ kind: "move", entry })}>
            {full ? "Alterar data" : "Adiantar"}
          </DropdownMenuItem>
        )}
        {!full &&
          data?.self &&
          entry.advancedFrom &&
          athleteMayMove(entry.date, entry.advancedFrom, today, entry.advancedFrom) && (
            <DropdownMenuItem onClick={() => void move(entry, entry.advancedFrom!, null, true)}>
              Voltar para {shortDay(entry.advancedFrom)}
            </DropdownMenuItem>
          )}
        {full && (
          <>
            <DropdownMenuItem
              onClick={() =>
                void run(async () => {
                  await copyCalendarWorkout({
                    data: { studentId, id: entry.id, date: entry.date },
                  });
                  toast.success("Treino duplicado no mesmo dia.");
                })
              }
            >
              Duplicar
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => setOpen({ kind: "copy", entry })}>
              Copiar para outro dia
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => setOpen({ kind: "library", entry })}>
              Salvar na biblioteca
            </DropdownMenuItem>
          </>
        )}
        {(manual || (entry.date <= today && !done)) && (
          <DropdownMenuItem
            onClick={() =>
              void run(async () => {
                await completeCalendarWorkout({
                  data: { studentId, id: entry.id, seen: entry.seen, done: !manual },
                });
              })
            }
          >
            {manual ? "Desmarcar como feito" : "Marcar como feito"}
          </DropdownMenuItem>
        )}
        {garmin && garmin !== "sent" && garmin !== "plan" && entry.date >= today && (
          <DropdownMenuItem
            onClick={() =>
              garmin === "unconfirmed"
                ? setOpen({ kind: "resend", entry })
                : void send(entry, false)
            }
          >
            Sincronizar com o Garmin
          </DropdownMenuItem>
        )}
        {full && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="text-destructive focus:text-destructive"
              onClick={() => setOpen({ kind: "delete", entry })}
            >
              Excluir
            </DropdownMenuItem>
          </>
        )}
      </>
    );
  }

  const send = (entry: CalendarEntry, force: boolean) =>
    run(async () => {
      await sendCalendarWorkout({ data: { studentId, id: entry.id, force } });
      toast.success("Treino no Garmin. O relógio recebe na próxima sincronização.");
    });

  const save = (workout: Workout, to: { date: string } | { id: string; seen: string }) =>
    run(async () => {
      const parsed = calendarWorkoutSchema.safeParse({
        code: workout.code,
        type: workout.type,
        zones: workout.zones,
        sections: workout.sections.filter((s) => s.items.length > 0),
        note: workout.note,
      });
      if (!parsed.success)
        throw new Error("Confira as etapas: cada uma precisa de um valor maior que zero.");
      await saveCalendarWorkout({ data: { studentId, workout: parsed.data, to } });
      toast.success("Treino salvo.");
    });

  const title =
    view === "mes"
      ? dayText(date, { month: "long", year: "numeric" })
      : `${dayText(from, { day: "2-digit", month: "short" })} a ${dayText(to, { day: "2-digit", month: "short", year: "numeric" })}`;

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collision}
      onDragStart={({ active }) => setDragging(entries.find((e) => e.id === active.id) ?? null)}
      onDragOver={onDragOver}
      onDragCancel={() => {
        clearTimeout(turnTimer.current);
        setDragging(null);
      }}
      onDragEnd={({ over }) => {
        clearTimeout(turnTimer.current);
        const target = over?.data.current as { date?: string; before?: string } | undefined;
        if (dragging && target?.date && target.before !== dragging.id)
          void move(dragging, target.date, target.before ?? null);
        setDragging(null);
      }}
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <NavButton
            id="anterior"
            label="Anterior"
            onClick={() => onNavigate({ date: shiftView(date, view, -1) })}
          >
            <ChevronLeft />
          </NavButton>
          <NavButton
            id="proximo"
            label="Próximo"
            onClick={() => onNavigate({ date: shiftView(date, view, 1) })}
          >
            <ChevronRight />
          </NavButton>
          <Button variant="outline" size="sm" onClick={() => onNavigate({ date: today })}>
            Hoje
          </Button>
          <h2 className="text-lg font-semibold first-letter:uppercase">{title}</h2>
          <div className="ml-auto flex flex-wrap gap-2">
            <div className="flex rounded-md border p-0.5">
              {(["semana", "mes"] as const).map((v) => (
                <Button
                  key={v}
                  size="sm"
                  variant={v === view ? "secondary" : "ghost"}
                  aria-pressed={v === view}
                  className="h-7"
                  onClick={() => onNavigate({ view: v })}
                >
                  {v === "mes" ? "Mês" : "Semana"}
                </Button>
              ))}
            </div>
            {full && (
              <Button size="sm" onClick={() => setOpen({ kind: "apply" })}>
                <CalendarPlus /> Aplicar planilha
              </Button>
            )}
          </div>
        </div>

        {runs.some(visible) && (
          <GarminCredit
            label="Corridas feitas: dados de"
            devices={runs.filter(visible).map((r) => r.device)}
          />
        )}
        <ReviewNotice studentId={studentId} />
        {planWeeks.size > 0 && (
          <p className="text-xs text-muted-foreground">
            {full
              ? "Semanas sem treinos no calendário mostram a planilha, só para leitura. Para mudar os treinos por aqui, use “Aplicar planilha”: a semana que recebe um treino passa a seguir só o calendário."
              : "Os treinos mostrados são os da sua planilha."}
          </p>
        )}

        {query.isError ? (
          <p role="alert" className="rounded-md border p-4 text-sm text-destructive">
            Não foi possível carregar o calendário.{" "}
            <button className="underline" onClick={() => void query.refetch()}>
              Tentar de novo
            </button>
          </p>
        ) : !data ? (
          <p className="p-4 text-sm text-muted-foreground">Carregando…</p>
        ) : (
          <div className={cn("space-y-4 lg:space-y-1", query.isPlaceholderData && "opacity-60")}>
            <div className="hidden grid-cols-[repeat(7,minmax(0,1fr))_11rem] gap-1 text-center text-xs font-medium text-muted-foreground lg:grid">
              {weekDates(weeks[0]).map((d) => (
                <span key={d} className="uppercase">
                  {dayText(d, { weekday: "short" }).replace(".", "")}
                </span>
              ))}
              <span />
            </div>
            {weeks.map((monday) => (
              <div key={monday} className="grid gap-1 lg:grid-cols-[repeat(7,minmax(0,1fr))_11rem]">
                {weekDates(monday).map((day) => (
                  <Day
                    key={day}
                    date={day}
                    today={today}
                    outside={view === "mes" && day.slice(0, 7) !== date.slice(0, 7)}
                    empty={!entries.some((e) => e.date === day)}
                    rest={isRest(day) && !runs.some((r) => r.date === day)}
                    review={
                      review.open.some((i) => i.date === day) && (
                        <Link
                          to="/resultados/revisar"
                          search={{ aluno: studentId, de: day, ate: day }}
                          className="flex items-center gap-1 rounded-sm font-medium text-primary underline-offset-2 hover:underline"
                          aria-label={`Revisar corridas de ${shortDay(day)}`}
                          title="Revisar corridas"
                        >
                          <MessageCircleQuestion className="size-3.5" aria-hidden />
                          <span className="lg:hidden">Revisar</span>
                        </Link>
                      )
                    }
                    runs={runs
                      .filter(
                        (r) =>
                          r.date === day &&
                          !entries.some((e) => e.ref === r.ref && e.date === r.date),
                      )
                      .map((r) => (
                        <RunCard
                          key={r.id}
                          run={r}
                          workout={entries.find((e) => e.ref === r.ref) ?? null}
                          onOpen={() => setOpen({ kind: "run", run: r })}
                        />
                      ))}
                    add={
                      full && (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              size="icon"
                              variant="ghost"
                              className="size-6 opacity-60 hover:opacity-100"
                              aria-label={`Adicionar treino em ${shortDay(day)}`}
                            >
                              <Plus className="size-3.5" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onClick={() => setOpen({ kind: "new", date: day })}>
                              <Plus /> Novo treino
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onClick={() => setOpen({ kind: "fromLibrary", date: day })}
                            >
                              <BookOpen /> Da biblioteca
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )
                    }
                  >
                    {entries
                      .filter((e) => e.date === day)
                      .map((entry) => (
                        <WorkoutCard
                          key={entry.id}
                          entry={entry}
                          ftp={ftp}
                          outcome={outcome(entry)}
                          garmin={data.garmin?.[entry.id] ?? null}
                          detailed={view === "semana"}
                          draggable={full && entry.source === "calendar"}
                          menu={menuFor(entry)}
                          onOpen={() => {
                            const { run: linked } = outcome(entry);
                            setOpen(
                              linked ? { kind: "run", run: linked } : { kind: "view", entry },
                            );
                          }}
                        />
                      ))}
                  </Day>
                ))}
                <WeekSummary totals={weekTotals(monday, entries, runs, today, since, criteria)} />
              </div>
            ))}
            {!entries.some(visible) && (
              <p className="text-sm text-muted-foreground">
                {full
                  ? "Nenhum treino neste período. Use “Aplicar planilha” ou o + de um dia."
                  : "Nenhum treino neste período."}
              </p>
            )}
          </div>
        )}
      </div>

      <DragOverlay dropAnimation={null}>
        {dragging && (
          <div className="w-44 rotate-1 cursor-grabbing">
            <WorkoutCardBody
              entry={dragging}
              ftp={ftp}
              outcome={outcome(dragging)}
              garmin={null}
              detailed={false}
            />
          </div>
        )}
      </DragOverlay>

      {open?.kind === "apply" && (
        <ApplyPlanDialog
          studentId={studentId}
          today={today}
          onClose={() => setOpen(null)}
          onApplied={(start) => {
            setOpen(null);
            void refresh();
            onNavigate({ date: start });
          }}
        />
      )}
      {(open?.kind === "edit" || open?.kind === "new") && (
        <WorkoutEditorDialog
          mode={open.kind === "new" ? "new" : "added"}
          title={open.kind === "new" ? `Novo treino em ${shortDay(open.date)}` : "Editar treino"}
          initial={"entry" in open ? (open.entry.workout as unknown as Workout) : BLANK}
          workoutTypesList={WORKOUT_TYPE_NAMES}
          onCancel={() => setOpen(null)}
          onSaveWorkout={(workout) => {
            if (!busy)
              void save(
                workout,
                "entry" in open
                  ? { id: open.entry.id, seen: open.entry.seen }
                  : { date: open.date },
              );
          }}
        />
      )}
      {open?.kind === "run" && (
        <RunDetailsDialog
          studentId={studentId}
          run={open.run}
          onClose={() => {
            setOpen(null);
            void refresh();
          }}
        />
      )}
      {open?.kind === "view" && data && (
        <Dialog open onOpenChange={(o) => !o && setOpen(null)}>
          <DialogContent className="max-h-[90dvh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{workoutName(open.entry.workout)}</DialogTitle>
              <DialogDescription>
                {[
                  dayText(open.entry.date, { weekday: "long", day: "2-digit", month: "long" }),
                  open.entry.minutes !== null && minutesText(open.entry.minutes),
                  open.entry.meters !== null && kmText(open.entry.meters),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </DialogDescription>
            </DialogHeader>
            <StepsChart segments={segmentsOf(open.entry.workout, ftp)} className="h-16" />
            <ul className="space-y-1 text-sm">
              {stepLines(open.entry, data.zones).map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
            {open.entry.workout.note && (
              <p className="rounded-md bg-muted/50 p-3 text-sm whitespace-pre-wrap">
                {open.entry.workout.note}
              </p>
            )}
            {data.garmin && open.entry.source === "calendar" && (
              <p className="text-xs text-muted-foreground">
                Garmin: {GARMIN_LABEL[data.garmin[open.entry.id] ?? "none"]}
              </p>
            )}
            {full && open.entry.source === "calendar" && (
              <DialogFooter>
                <Button onClick={() => setOpen({ kind: "edit", entry: open.entry })}>
                  Editar treino
                </Button>
              </DialogFooter>
            )}
          </DialogContent>
        </Dialog>
      )}
      {(open?.kind === "move" || open?.kind === "copy") && (
        <DateDialog
          title={
            open.kind === "copy"
              ? "Copiar para outro dia"
              : full
                ? "Alterar data"
                : "Adiantar treino"
          }
          name={workoutName(open.entry.workout)}
          initial={full ? open.entry.date : today}
          min={full ? undefined : today}
          max={full ? undefined : addDays(open.entry.date, -1)}
          busy={busy}
          onClose={() => setOpen(null)}
          onPick={(day) => {
            const { entry, kind } = open;
            if (kind === "move") {
              setOpen(null);
              void move(entry, day, null);
            } else
              void run(async () => {
                await copyCalendarWorkout({ data: { studentId, id: entry.id, date: day } });
                toast.success(`Copiado para ${shortDay(day)}.`);
              });
          }}
        />
      )}
      {open?.kind === "library" && (
        <LibraryNameDialog
          initial={workoutName(open.entry.workout)}
          busy={busy}
          onClose={() => setOpen(null)}
          onSave={(name) =>
            void run(async () => {
              await saveToCalendarLibrary({ data: { studentId, id: open.entry.id, name } });
              void qc.invalidateQueries({ queryKey: ["calendar-library"] });
              toast.success("Salvo na biblioteca.");
            })
          }
        />
      )}
      {open?.kind === "fromLibrary" && (
        <LibraryDialog
          date={open.date}
          busy={busy}
          onClose={() => setOpen(null)}
          onPick={(workout) =>
            void run(async () => {
              await saveCalendarWorkout({ data: { studentId, workout, to: { date: open.date } } });
              toast.success("Treino adicionado.");
            })
          }
        />
      )}
      {open?.kind === "delete" && (
        <ConfirmDialog
          title={`Excluir ${workoutName(open.entry.workout)}?`}
          text={`O treino de ${shortDay(open.entry.date)} sai do calendário e, se já foi enviado, do Garmin. As corridas feitas não são apagadas.`}
          action="Excluir"
          destructive
          busy={busy}
          onClose={() => setOpen(null)}
          onConfirm={() =>
            void run(async () => {
              const { leftOnGarmin } = await deleteCalendarWorkout({
                data: { studentId, id: open.entry.id, seen: open.entry.seen },
              });
              if (leftOnGarmin)
                toast.warning(
                  "Treino excluído do calendário, mas pode continuar no Garmin. O atleta precisa apagar por lá.",
                );
              else toast.success("Treino excluído.");
            })
          }
        />
      )}
      {open?.kind === "resend" && (
        <ConfirmDialog
          title="Enviar de novo ao Garmin?"
          text="A Garmin não confirmou o envio anterior. Veja antes no Garmin Connect se o treino chegou: enviar de novo pode deixá-lo repetido."
          action="Enviar de novo"
          busy={busy}
          onClose={() => setOpen(null)}
          onConfirm={() => void send(open.entry, true)}
        />
      )}
    </DndContext>
  );
}

function NavButton({
  id,
  label,
  onClick,
  children,
}: {
  id: string;
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id });
  return (
    <Button
      ref={setNodeRef}
      variant="outline"
      size="icon"
      className={cn("size-8", isOver && "ring-2 ring-primary")}
      aria-label={label}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

function Day({
  date,
  today,
  outside,
  empty,
  rest,
  review,
  runs,
  add,
  children,
}: {
  date: string;
  today: string;
  outside: boolean;
  empty: boolean;
  rest: boolean;
  /** Atalho para a dúvida do dia, se houver. */
  review: ReactNode;
  runs: ReactNode;
  add: ReactNode;
  children: ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `dia:${date}`, data: { date } });
  const isToday = date === today;
  return (
    <section
      ref={setNodeRef}
      data-dia={date}
      aria-label={dayText(date, { weekday: "long", day: "2-digit", month: "long" })}
      className={cn(
        "min-h-12 rounded-md border p-1.5 lg:min-h-28",
        empty ? "border-dashed bg-muted/20" : "bg-background",
        outside && "opacity-60",
        isToday && "border-solid border-primary ring-1 ring-primary",
        isOver && "bg-primary/10",
      )}
    >
      <header className="mb-1 flex h-6 items-center gap-1 text-xs">
        <span className={cn("font-medium", isToday && "text-primary")}>
          <span className="lg:hidden">{shortDay(date)}</span>
          <span className="hidden lg:inline">
            {Number(date.slice(8)) === 1
              ? dayText(date, { day: "numeric", month: "short" })
              : Number(date.slice(8))}
          </span>
        </span>
        {isToday && <span className="text-primary">Hoje</span>}
        {review}
        <span className="ml-auto">{add}</span>
      </header>
      <div className="space-y-1.5">
        {children}
        {runs}
        {rest && (
          <p className="flex items-center gap-1 px-1 text-[11px] text-purple-700 dark:text-purple-300">
            <Moon className="size-3 shrink-0" aria-hidden /> Descanso
          </p>
        )}
      </div>
    </section>
  );
}

function DateDialog(props: {
  title: string;
  name: string;
  initial: string;
  min?: string;
  max?: string;
  busy: boolean;
  onClose: () => void;
  onPick: (date: string) => void;
}) {
  const [value, setValue] = useState(props.initial);
  const valid =
    value !== "" && (!props.min || value >= props.min) && (!props.max || value <= props.max);
  return (
    <Dialog open onOpenChange={(o) => !o && props.onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{props.title}</DialogTitle>
          <DialogDescription>{props.name}</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="calendario-data">Nova data</Label>
          <Input
            id="calendario-data"
            type="date"
            value={value}
            min={props.min}
            max={props.max}
            onChange={(e) => setValue(e.target.value)}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={props.onClose}>
            Cancelar
          </Button>
          <Button disabled={!valid || props.busy} onClick={() => props.onPick(value)}>
            Confirmar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function LibraryNameDialog(props: {
  initial: string;
  busy: boolean;
  onClose: () => void;
  onSave: (name: string) => void;
}) {
  const [name, setName] = useState(props.initial);
  return (
    <Dialog open onOpenChange={(o) => !o && props.onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Salvar na biblioteca</DialogTitle>
          <DialogDescription>
            A biblioteca guarda uma cópia, disponível para os treinadores da sua assessoria.
          </DialogDescription>
        </DialogHeader>
        <Input
          aria-label="Nome do treino"
          value={name}
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
        />
        <DialogFooter>
          <Button variant="outline" onClick={props.onClose}>
            Cancelar
          </Button>
          <Button disabled={!name.trim() || props.busy} onClick={() => props.onSave(name.trim())}>
            Salvar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function LibraryDialog(props: {
  date: string;
  busy: boolean;
  onClose: () => void;
  onPick: (workout: CalendarEntry["workout"]) => void;
}) {
  const qc = useQueryClient();
  const { data, isPending, isError } = useQuery({
    queryKey: ["calendar-library"],
    queryFn: () => listCalendarLibrary(),
  });
  const [search, setSearch] = useState("");
  const found = (data ?? []).filter((i) => i.name.toLowerCase().includes(search.toLowerCase()));
  return (
    <Dialog open onOpenChange={(o) => !o && props.onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Biblioteca</DialogTitle>
          <DialogDescription>Escolha um treino para {shortDay(props.date)}.</DialogDescription>
        </DialogHeader>
        <Input
          aria-label="Buscar na biblioteca"
          placeholder="Buscar…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {found.length === 0 && (
          <p className="text-sm text-muted-foreground">
            {isPending
              ? "Carregando…"
              : isError
                ? "Não foi possível carregar a biblioteca."
                : data.length === 0
                  ? "A biblioteca está vazia. Use “Salvar na biblioteca” no menu de um treino."
                  : "Nenhum treino com esse nome."}
          </p>
        )}
        <ul className="space-y-1">
          {found.map((i) => (
            <li key={i.id} className="flex items-center gap-2 rounded-md border p-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{i.name}</p>
                <StepsChart segments={segmentsOf(i.workout, 0)} className="mt-1 h-4" />
              </div>
              {i.mine && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    void deleteFromCalendarLibrary({ data: { id: i.id } })
                      .then(() => qc.invalidateQueries({ queryKey: ["calendar-library"] }))
                      .catch(async (e) => toast.error(await errorText(e)))
                  }
                >
                  Excluir
                </Button>
              )}
              <Button size="sm" disabled={props.busy} onClick={() => props.onPick(i.workout)}>
                Usar
              </Button>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}

function ConfirmDialog(props: {
  title: string;
  text: string;
  action: string;
  destructive?: boolean;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog open onOpenChange={(o) => !o && props.onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{props.title}</DialogTitle>
          <DialogDescription>{props.text}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={props.onClose}>
            Cancelar
          </Button>
          <Button
            variant={props.destructive ? "destructive" : "default"}
            disabled={props.busy}
            onClick={props.onConfirm}
          >
            {props.action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
