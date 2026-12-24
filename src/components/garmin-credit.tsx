import { garminCredit } from "@/lib/garmin-activities";
import { cn } from "@/lib/utils";

/**
 * Crédito da Garmin (API Brand Guidelines, 6.30.2025). Fica logo abaixo do título
 * dos dados; nunca em rodapé, dica ou área recolhida. Em totais e
 * contas, `label` diz que foram calculados com esses dados.
 */
export function GarminCredit({
  devices,
  label = "Dados:",
  className,
}: {
  devices: (string | null | undefined)[];
  label?: string;
  className?: string;
}) {
  return (
    <p className={cn("text-xs text-muted-foreground", className)}>
      {label} {garminCredit(devices)}
    </p>
  );
}
