import type { WeekTotals } from "@/lib/training-calendar";
import { kmText, minutesText } from "./shared";

export function WeekSummary({ totals }: { totals: WeekTotals }) {
  const rows = [
    ["Treinos", String(totals.done), String(totals.planned)],
    ["Distância", kmText(totals.doneMeters), kmText(totals.plannedMeters)],
    ["Tempo", minutesText(totals.doneMinutes), minutesText(totals.plannedMinutes)],
  ];
  return (
    <div className="space-y-1.5 rounded-md bg-muted/50 p-2 text-[11px]">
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
      <p title="Treinos feitos entre os que já venceram. O de hoje só entra depois de feito.">
        Adesão: <strong>{totals.adherence === null ? "—" : `${totals.adherence}%`}</strong>
      </p>
      {totals.incomplete && (
        <p className="text-muted-foreground">Sem avaliação, parte dos totais não é estimada.</p>
      )}
    </div>
  );
}
