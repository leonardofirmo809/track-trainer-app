import { Lock } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";

/**
 * Shown in place of the creation flow (student data + week configuration
 * cards) when the student has no existing plan for this distance AND the
 * company's commercial plan doesn't unlock it (getPlanilhaNkmData's
 * canCreate === false). Never shown when a plan already exists — an
 * existing plan stays fully visible/editable regardless of company plan;
 * see training-plan-access.ts for the rule this mirrors.
 */
export function PlanUpsellLock({ distanceLabel }: { distanceLabel: string }) {
  return (
    <Card className="border-dashed">
      <CardContent className="py-10 flex flex-col items-center text-center gap-3">
        <span className="inline-flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Lock className="size-5" />
        </span>
        <div>
          <p className="font-display text-lg font-bold">Planilha de {distanceLabel} bloqueada</p>
          <p className="text-muted-foreground text-sm mt-1">Disponível no Plano Completo</p>
        </div>
      </CardContent>
    </Card>
  );
}
