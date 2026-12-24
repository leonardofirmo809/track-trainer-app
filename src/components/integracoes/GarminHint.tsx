import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Watch } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getGarminStatus } from "@/lib/garmin.functions";

/** No início do atleta: o que falta para usar o Garmin. Some quando está tudo pronto. */
export function GarminHint() {
  const { data: status } = useQuery({
    queryKey: ["garmin-status"],
    queryFn: () => getGarminStatus(),
    staleTime: 30_000,
  });
  if (!status?.available) return null;

  let text: string;
  if (!status.connected)
    text =
      "Conecte seu Garmin Connect para receber os treinos no relógio e registrar suas corridas aqui.";
  else if (
    status.state === "connected" &&
    status.company &&
    ((status.activePurposes.includes("workouts") && !status.company.workouts) ||
      (status.activePurposes.includes("activities") && !status.company.data))
  )
    text = `Garmin conectado. Escolha se ${status.company.name} pode enviar treinos e ver suas corridas.`;
  else return null;

  return (
    <div className="flex flex-wrap items-center gap-3 rounded-md border bg-card p-3 text-sm">
      <Watch className="size-4 shrink-0 text-primary" />
      <span className="min-w-0 flex-1 basis-52">{text}</span>
      <Button asChild size="sm" variant="outline">
        <Link to="/minha-conta">{status.connected ? "Escolher" : "Conectar"}</Link>
      </Button>
    </div>
  );
}
