import type { WeekTotals } from "@/lib/training-match";
import { kmText, minutesText } from "./shared";

export function WeekSummary({ totals: t }: { totals: WeekTotals }) {
  const rows = [
    ["Treinos", t.noData ? "—" : String(t.done), String(t.planned)],
    ["Distância", t.noData ? "—" : kmText(t.doneMeters), kmText(t.plannedMeters)],
    ["Tempo", t.noData ? "—" : minutesText(t.doneMinutes), minutesText(t.plannedMinutes)],
  ];
  const notes = [
    t.partial > 0 && `${t.partial} ${t.partial === 1 ? "parcial" : "parciais"}`,
    t.missed > 0 && `${t.missed} ${t.missed === 1 ? "não feito" : "não feitos"}`,
  ].filter(Boolean);
  return (
    <div className="space-y-1.5 rounded-md bg-muted/50 p-2 text-[11px]" data-resumo>
      <p className="font-semibold">Resumo da semana</p>
      <table className="w-full tabular-nums">
        <thead className="text-muted-foreground">
          <tr>
            <th />
            <th className="text-right font-normal">Feito</th>
            <th className="text-right font-normal">Previsto</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, done, planned]) => (
            <tr key={label}>
              <th className="text-left font-normal text-muted-foreground">{label}</th>
              <td className="text-right font-medium">{done}</td>
              <td className="text-right">{planned}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {notes.length > 0 && <p>{notes.join(" · ")}</p>}
      {t.extras > 0 && (
        <p>
          Extras: <strong>{t.extras}</strong> · {kmText(t.extraMeters)} ·{" "}
          {minutesText(t.extraMinutes)}
        </p>
      )}
      <p title="Treinos feitos, parciais incluídos, entre os que já venceram. O de hoje só entra depois de feito.">
        Adesão: <strong>{t.adherence === null ? "—" : `${t.adherence}%`}</strong>
      </p>
      {t.incomplete && t.planned > 0 && (
        <p className="text-muted-foreground">Sem avaliação, parte dos totais não é estimada.</p>
      )}
    </div>
  );
}
