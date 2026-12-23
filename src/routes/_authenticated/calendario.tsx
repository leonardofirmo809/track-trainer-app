import { createFileRoute } from "@tanstack/react-router";
import { AthletePicker } from "@/components/calendario/AthletePicker";
import { TrainingCalendar, type CalendarView } from "@/components/calendario/TrainingCalendar";
import { todayInBrazil } from "@/lib/plan-moves";
import { useOwnStudent } from "@/lib/use-own-student";

type Search = { aluno?: string; data?: string; ver?: CalendarView };

export const Route = createFileRoute("/_authenticated/calendario")({
  validateSearch: (s: Record<string, unknown>): Search => ({
    ...(typeof s.aluno === "string" ? { aluno: s.aluno } : {}),
    ...(typeof s.data === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(s.data) &&
    !Number.isNaN(Date.parse(s.data))
      ? { data: s.data }
      : {}),
    ...(s.ver === "semana" ? { ver: s.ver } : {}),
  }),
  component: CalendarPage,
});

function CalendarPage() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const own = useOwnStudent(search.aluno);
  const studentId = own.self ? own.studentId : (search.aluno ?? "");
  const go = (patch: Search) =>
    void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="font-display text-2xl font-bold">Calendário de treinos</h1>
        {!own.self && <AthletePicker value={studentId} onChange={(aluno) => go({ aluno })} />}
      </div>
      {studentId ? (
        <TrainingCalendar
          key={studentId}
          studentId={studentId}
          date={search.data ?? todayInBrazil()}
          view={search.ver ?? "mes"}
          onNavigate={({ date, view }) =>
            go({
              ...(date ? { data: date } : {}),
              ...(view ? { ver: view === "semana" ? view : undefined } : {}),
            })
          }
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          {!own.self
            ? "Escolha um atleta para ver o calendário."
            : own.failed
              ? "Não foi possível carregar seu cadastro. Atualize a página."
              : own.loading
                ? "Carregando…"
                : "Complete seu cadastro de corredor para usar o calendário."}
        </p>
      )}
    </div>
  );
}
