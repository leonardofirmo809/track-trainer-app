import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { runDateLabel, runKm, runText, runTimeLabel, runTypeLabel } from "@/lib/garmin-activities";
import type { CompletedRun } from "@/lib/completed-run";
import { RunLinkSection, useRunLink } from "@/components/resultados/RunLinkSection";
import { CURVES, paceSeconds, type Curve, type RunDetails } from "@/lib/garmin-run-details";
import { GarminCredit } from "@/components/garmin-credit";
import { getRunDetails } from "@/lib/training-results.functions";
import { compareIntensity, type ZoneShare } from "@/lib/training-compare";
import { paceText } from "@/lib/training-results";

const clock = (seconds: number) => {
  const s = Math.round(seconds);
  const mmss = `${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  return s >= 3600 ? `${Math.floor(s / 3600)}:${mmss}` : mmss.replace(/^0(?=\d:)/, "");
};
const whole = (n: number) => Math.round(n).toLocaleString("pt-BR");

export function RunDetailsDialog({
  studentId,
  run,
  onClose,
}: {
  studentId: string;
  run: CompletedRun;
  onClose: () => void;
}) {
  const { data, isPending, isError } = useQuery({
    queryKey: ["run-details", studentId, run.id],
    queryFn: () => getRunDetails({ data: { studentId, runId: run.id } }),
  });
  const planned = useRunLink(studentId, run.id).data?.linked?.zones ?? null;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {run.type ? runTypeLabel(run.type) : "Corrida"} · {runDateLabel(run.date)}
            {run.startedAt && `, ${runTimeLabel(run.startedAt, run.utcOffset)}`}
          </DialogTitle>
          <GarminCredit devices={[run.device]} />
          <DialogDescription>{runText(run)}</DialogDescription>
        </DialogHeader>
        <RunLinkSection studentId={studentId} run={run} onDiscarded={onClose} />
        {isPending ? (
          <p className="text-sm text-muted-foreground">Carregando…</p>
        ) : isError ? (
          <p role="alert" className="text-sm text-destructive">
            Não foi possível carregar os detalhes. Feche e tente de novo.
          </p>
        ) : data.state === "not_allowed" ? (
          <p className="text-sm text-muted-foreground">
            {data.self ? (
              <>
                Os detalhes só chegam depois que você autoriza em{" "}
                <Link to="/minha-conta" className="text-primary underline">
                  Minha conta
                </Link>
                , e valem para as próximas corridas.
              </>
            ) : (
              "O atleta ainda não permitiu que a assessoria veja os detalhes. Ele faz isso em Minha conta."
            )}
          </p>
        ) : (
          <div className="min-w-0 space-y-6">
            <Extras extras={data.extras} moving={data.details?.movingSeconds ?? null} />
            {data.zones.length > 0 && <Zones zones={data.zones} planned={planned} />}
            {data.details ? (
              <>
                {!!data.details.splits?.length && (
                  <Laps title="Parciais por quilômetro" first="Km" laps={data.details.splits} />
                )}
                {data.details.laps.length > 0 && (
                  <Laps title="Voltas" first="Volta" laps={data.details.laps} />
                )}
                <Curves details={data.details} />
              </>
            ) : (
              <p className="text-sm text-muted-foreground">
                As voltas e os gráficos desta corrida não chegaram do Garmin. Eles existem só para
                corridas gravadas depois da autorização.
              </p>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="min-w-0 space-y-2">
      <div>
        <h3 className="text-sm font-semibold">{title}</h3>
        {note && <p className="text-xs text-muted-foreground">{note}</p>}
      </div>
      {children}
    </section>
  );
}

type Loaded = Extract<Awaited<ReturnType<typeof getRunDetails>>, { state: "ready" }>;

function Extras({ extras: e, moving }: { extras: Loaded["extras"]; moving: number | null }) {
  const items: [string, string | null][] = [
    ["Tempo em movimento", moving && clock(moving)],
    ["Batimento máximo", e.maxHeartRate && `${e.maxHeartRate} bpm`],
    ["Ritmo mais rápido", e.maxSpeed && paceText(1000 / e.maxSpeed, 1000)],
    ["Cadência média", e.avgCadence && `${whole(e.avgCadence)} passos/min`],
    ["Cadência máxima", e.maxCadence && `${whole(e.maxCadence)} passos/min`],
    ["Subida", e.elevationGain === null ? null : `${whole(e.elevationGain)} m`],
    ["Descida", e.elevationLoss === null ? null : `${whole(e.elevationLoss)} m`],
    ["Calorias", e.calories && `${whole(e.calories)} kcal`],
    ["Passos", e.steps && whole(e.steps)],
  ].map(([label, value]) => [label as string, (value || null) as string | null]);
  const shown = items.filter(([, value]) => value !== null);
  if (shown.length === 0) return null;
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
      {shown.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="break-words font-semibold">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const INTENSITY_VERDICT = {
  on: "Intensidade como prevista",
  harder: "Mais forte que o previsto",
  easier: "Mais leve que o previsto",
};

function Zones({ zones, planned }: { zones: Loaded["zones"]; planned: ZoneShare[] | null }) {
  const plannedOf = (id: string) => planned?.find((z) => z.id === id) ?? null;
  const max = Math.max(...zones.map((z) => z.percent), ...(planned ?? []).map((z) => z.percent), 1);
  const intensity = compareIntensity(planned, zones);
  const bar = (percent: number, color: string) => (
    <span
      className={`block min-w-0.5 rounded-r ${planned ? "h-2.5" : "h-4"} ${color}`}
      style={{ width: `${(percent / max) * 100}%` }}
    />
  );
  return (
    <Section title="Tempo em cada zona de ritmo" note="Pelas zonas da última avaliação.">
      {intensity && (
        <p className="text-sm">
          <strong>{INTENSITY_VERDICT[intensity.verdict]}.</strong> Em Z1 e Z2: {intensity.doneEasy}%
          do tempo, com {intensity.plannedEasy}% previstos.
        </p>
      )}
      {planned && (
        <p className="flex gap-4 text-xs text-muted-foreground" aria-hidden>
          <span className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm bg-muted-foreground/50" /> Previsto
          </span>
          <span className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm bg-primary" /> Realizado
          </span>
        </p>
      )}
      <ul className="space-y-2 text-sm">
        {zones.map((z) => {
          const p = plannedOf(z.id);
          return (
            <li key={z.id} className="grid grid-cols-[2rem_1fr_7rem] items-center gap-2">
              <span className="font-medium">{z.id}</span>
              <span aria-hidden className="space-y-0.5">
                {!!p?.seconds && bar(p.percent, "bg-muted-foreground/50")}
                {z.seconds > 0 && bar(z.percent, "bg-primary")}
              </span>
              <span className="text-right text-xs tabular-nums text-muted-foreground">
                {p && (
                  <span className="block">
                    <span className="sr-only">Previsto: </span>
                    {p.percent}% · {clock(p.seconds)}
                  </span>
                )}
                <span className="block text-foreground">
                  <span className="sr-only">Realizado: </span>
                  {z.percent}% · {clock(z.seconds)}
                </span>
              </span>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

function Laps({ title, first, laps }: { title: string; first: string; laps: RunDetails["laps"] }) {
  return (
    <Section title={title}>
      <div className="overflow-x-auto">
        <table className="w-full text-right text-sm tabular-nums">
          <thead className="text-xs text-muted-foreground">
            <tr className="border-b">
              {[first, "Tempo", "Distância", "Ritmo", "Batimento", "Cadência"].map((h) => (
                <th key={h} scope="col" className="px-1 py-1.5 sm:px-2 font-medium first:text-left">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {laps.map((lap, i) => (
              <tr key={i} className="border-b last:border-0">
                <td className="px-1 py-1.5 sm:px-2 text-left font-medium">{i + 1}</td>
                <td className="px-1 py-1.5 sm:px-2">{clock(lap.seconds)}</td>
                <td className="px-1 py-1.5 sm:px-2">
                  {lap.meters === null
                    ? "—"
                    : lap.meters < 1000
                      ? `${whole(lap.meters)} m`
                      : runKm(lap.meters)}
                </td>
                <td className="px-1 py-1.5 sm:px-2">{paceText(lap.seconds, lap.meters ?? 0)}</td>
                <td className="px-1 py-1.5 sm:px-2">{lap.avgHeartRate ?? "—"}</td>
                <td className="px-1 py-1.5 sm:px-2">{lap.avgCadence ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}

const CURVE: Record<
  Curve,
  { title: string; text: (v: number) => string; tick: (v: number) => string }
> = {
  heartRate: { title: "Batimento (bpm)", text: (v) => `${whole(v)} bpm`, tick: whole },
  speed: {
    title: "Ritmo (min/km, mais rápido em cima)",
    text: (v) => `${clock(v)}/km`,
    tick: clock,
  },
  elevation: { title: "Altitude (m)", text: (v) => `${whole(v)} m`, tick: whole },
  cadence: { title: "Cadência (passos/min)", text: (v) => `${whole(v)} passos/min`, tick: whole },
  power: { title: "Potência (W)", text: (v) => `${whole(v)} W`, tick: whole },
};

function Curves({ details }: { details: RunDetails }) {
  return (
    <>
      {CURVES.map((curve) => {
        const raw = details.curves[curve];
        if (!raw) return null;
        // Ritmo de caminhada muito lenta achataria o resto do gráfico.
        const values = raw.map((v) => {
          if (curve !== "speed") return v;
          const pace = paceSeconds(v);
          return pace !== null && pace <= 900 ? pace : null;
        });
        if (!values.some((v) => v !== null)) return null;
        return <CurveChart key={curve} curve={curve} step={details.step} values={values} />;
      })}
    </>
  );
}

/** Marcas em intervalos redondos, no máximo umas seis. */
function roundTicks(from: number, to: number, steps: number[], max = 6): number[] {
  const step = steps.find((s) => (to - from) / s <= max) ?? (to - from) / max;
  const first = Math.ceil(from / step) * step;
  return Array.from({ length: Math.floor((to - first) / step) + 1 }, (_, i) => first + i * step);
}

function CurveChart({
  curve,
  step,
  values,
}: {
  curve: Curve;
  step: number;
  values: (number | null)[];
}) {
  const { title, text, tick } = CURVE[curve];
  const known = values.filter((v): v is number => v !== null);
  const [min, max] = known.reduce(
    ([a, b], v) => [Math.min(a, v), Math.max(b, v)],
    [Infinity, -Infinity],
  );
  const end = (values.length - 1) * step;
  const pace: [number, number] | null =
    curve === "speed" ? [Math.floor(min / 30) * 30, Math.ceil(max / 30) * 30] : null;
  const data = values.map((value, i) => ({ t: i * step, value }));
  return (
    <Section title={title} note={`De ${text(min)} a ${text(max)}`}>
      <div className="h-36" role="img" aria-label={`${title}: de ${text(min)} a ${text(max)}`}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} syncId="corrida" margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--border)" />
            <XAxis
              dataKey="t"
              type="number"
              domain={[0, end]}
              ticks={roundTicks(0, end, [60, 120, 300, 600, 900, 1200, 1800, 3600])}
              tickFormatter={clock}
              tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
              stroke="var(--border)"
            />
            <YAxis
              domain={pace ?? ["auto", "auto"]}
              ticks={pace ? roundTicks(...pace, [30, 60, 120, 300], 4) : undefined}
              reversed={curve === "speed"}
              tickFormatter={tick}
              tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
              axisLine={false}
              tickLine={false}
              tickCount={4}
              interval={0}
              width={40}
            />
            <Tooltip
              cursor={{ stroke: "var(--muted-foreground)", strokeWidth: 1 }}
              content={({ active, payload }) => {
                const point = payload?.[0]?.payload as { t: number; value: number | null };
                return active && point && point.value !== null ? (
                  <div className="rounded-md border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-sm">
                    <span className="font-semibold">{text(point.value)}</span>{" "}
                    <span className="text-muted-foreground">em {clock(point.t)}</span>
                  </div>
                ) : null;
              }}
            />
            <Line
              dataKey="value"
              stroke="var(--primary)"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              dot={false}
              activeDot={{ r: 4, stroke: "var(--background)", strokeWidth: 2 }}
              isAnimationActive={false}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </Section>
  );
}
