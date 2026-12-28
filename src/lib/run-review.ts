// Corridas que precisam de uma decisão: repetidas, com duas versões ou sem treino certo.
// Sem banco nem rede. Datas em AAAA-MM-DD.
import type { CompletedRun } from "./completed-run.ts";
import { outcomeOf, type Criteria, type LinkedRun, type Prescribed } from "./training-match.ts";

/** planned = nome do treino ligado a ela. */
export type ReviewRun = CompletedRun & { planned: string | null };
export type RunVersion = {
  /** Nulo = a gravada primeiro. */
  id: number | null;
  receivedAt: string;
  run: Omit<CompletedRun, "id" | "device">;
};
export type ReviewKind = "duplicate" | "overlap" | "versions" | "link";
export type ReviewIssue = {
  key: string;
  kind: ReviewKind;
  /** later = alguém deixou para depois. */
  state: "open" | "later";
  studentId: string;
  studentName: string;
  date: string;
  runs: ReviewRun[];
  versions: RunVersion[];
  /** Na dúvida sobre o treino: os treinos do dia ainda sem corrida. */
  workouts: string[];
};
export type ReviewDecision = {
  id: number;
  studentId: string;
  studentName: string;
  /** run = tirada dos indicadores, sem dúvida anterior. */
  kind: ReviewKind | "run";
  decision: "version" | "keep_one" | "keep_both" | "discard" | "link";
  planned: { name: string; date: string } | null;
  at: string;
  by: string | null;
  mine: boolean;
  undoneAt: string | null;
  undoneBy: string | null;
  run: ReviewRun;
  other: ReviewRun | null;
};

/** Tempo e distância quase iguais no mesmo horário: provavelmente a mesma corrida. */
const SAME = 0.9;
export function overlapKind(a: CompletedRun, b: CompletedRun): "duplicate" | "overlap" {
  const close = (x: number, y: number) => Math.min(x, y) >= SAME * Math.max(x, y);
  return close(a.durationSeconds, b.durationSeconds) &&
    (a.distanceMeters === null ||
      b.distanceMeters === null ||
      close(a.distanceMeters, b.distanceMeters))
    ? "duplicate"
    : "overlap";
}

type VersionData = {
  started_at: string;
  local_date: string;
  duration_seconds: number;
  distance_meters: number | null;
  avg_heart_rate: number | null;
  utc_offset_seconds: number | null;
  activity_type: string;
  is_manual: boolean;
};
type RawIssue = {
  kind: "versions" | "overlap";
  state: "open" | "later";
  studentId: string;
  studentName: string;
  run: ReviewRun;
  other?: ReviewRun;
  versions?: { id: number | null; receivedAt: string; data: VersionData }[];
};
type RawDecision = Omit<ReviewDecision, "kind"> & { kind: "versions" | "overlap" | "link" | "run" };
/** O que a função garmin_review devolve. */
export type RawReview = {
  issues: (RawIssue & { athleteId: string })[];
  decisions: (RawDecision & { athleteId: string })[];
  unlinked: { studentId: string; athleteId: string }[];
};

export function reviewIssue(raw: RawIssue): ReviewIssue {
  const { run, other } = raw;
  // Horário e tipo só acompanham a versão quando quem vê pode saber os da corrida.
  const full = run.startedAt !== undefined;
  return {
    key: `${raw.kind}:${raw.studentId}:${run.id}:${other?.id ?? ""}`,
    kind: other ? overlapKind(run, other) : "versions",
    state: raw.state,
    studentId: raw.studentId,
    studentName: raw.studentName,
    date: run.date,
    runs: other ? [run, other] : [run],
    versions: (raw.versions ?? []).map(({ id, receivedAt, data }) => ({
      id,
      receivedAt,
      run: {
        date: data.local_date,
        durationSeconds: data.duration_seconds,
        distanceMeters: data.distance_meters,
        avgHeartRate: data.avg_heart_rate,
        manual: data.is_manual,
        ...(full
          ? {
              startedAt: data.started_at,
              utcOffset: data.utc_offset_seconds,
              type: data.activity_type,
            }
          : {}),
      },
    })),
    workouts: [],
  };
}

export const reviewDecision = (raw: RawDecision): ReviewDecision => ({
  ...raw,
  kind: raw.kind === "overlap" && raw.other ? overlapKind(raw.run, raw.other) : (raw.kind as "run"),
});

/** Dias em que há corrida sem treino e treino sem corrida, e não dá para saber sozinho. */
export function linkIssues(input: {
  student: { id: string; name: string };
  items: Prescribed[];
  runs: LinkedRun[];
  from: string;
  today: string;
  receivingSince: string | null;
  criteria: Criteria;
  /** Corridas que alguém deixou para depois. */
  later: Set<string>;
}): ReviewIssue[] {
  const { student, items, runs, from, today, receivingSince, criteria, later } = input;
  const days = new Map<string, string[]>();
  for (const i of items) {
    if (i.date < from || i.date > today) continue;
    if (outcomeOf(i, runs, today, receivingSince, criteria).status !== "review") continue;
    days.set(i.date, [...(days.get(i.date) ?? []), i.name]);
  }
  return [...days].map(([date, workouts]) => {
    const own = runs.filter((r) => r.date === date && r.ref === null);
    return {
      key: `link:${student.id}:${date}`,
      kind: "link",
      state: own.every((r) => later.has(r.id)) ? "later" : "open",
      studentId: student.id,
      studentName: student.name,
      date,
      runs: own.map(({ ref: _, ...r }) => ({ ...r, planned: null })),
      versions: [],
      workouts,
    };
  });
}

/**
 * Junta tudo, do mais recente para o mais antigo. A dúvida sobre o treino espera a das
 * corridas repetidas: resolvida esta, aquela costuma se resolver sozinha.
 */
export function mergeIssues(stored: ReviewIssue[], links: ReviewIssue[]): ReviewIssue[] {
  const repeated = new Set(
    stored
      .filter((i) => i.runs.length > 1 && i.state === "open")
      .flatMap((i) => i.runs.map((r) => `${i.studentId}:${r.id}`)),
  );
  return [
    ...stored,
    ...links.filter((l) => !l.runs.some((r) => repeated.has(`${l.studentId}:${r.id}`))),
  ].sort(
    (a, b) =>
      b.date.localeCompare(a.date) ||
      a.studentName.localeCompare(b.studentName) ||
      a.key.localeCompare(b.key),
  );
}

export type ReviewFilter = { from?: string; to?: string; tipo?: ReviewKind };
export const matchesFilter = (
  x: { date: string; kind: ReviewKind | "run" },
  { from, to, tipo }: ReviewFilter,
) => (!from || x.date >= from) && (!to || x.date <= to) && (!tipo || x.kind === tipo);

// ── Textos ────────────────────────────────────────────────────────────────────

export const KIND_LABEL: Record<ReviewKind | "run", string> = {
  duplicate: "Corrida repetida?",
  overlap: "Mesmo horário",
  versions: "Duas versões",
  link: "Treino em dúvida",
  run: "Não contada",
};
export const KIND_HELP: Record<ReviewKind, string> = {
  duplicate:
    "Duas corridas quase iguais no mesmo horário. Costuma ser a mesma corrida gravada em dois aparelhos, e hoje as duas contam nos resultados.",
  overlap: "Duas corridas diferentes ocupam o mesmo horário, e hoje as duas contam nos resultados.",
  versions:
    "Esta corrida chegou mais de uma vez com dados diferentes, e o Garmin não informa qual é a mais nova.",
  link: "Há corrida e treino previsto neste dia, mas não dá para saber qual é de qual.",
};

export function decisionText(d: Pick<ReviewDecision, "decision" | "planned">): string {
  switch (d.decision) {
    case "version":
      return "Escolheu a versão que vale";
    case "keep_one":
      return "Ficou com uma corrida e deixou de contar a outra";
    case "keep_both":
      return "Manteve as duas corridas";
    case "discard":
      return "Deixou de contar a corrida";
    case "link":
      return d.planned ? `Ligou ao treino ${d.planned.name}` : "Marcou como atividade extra";
  }
}
