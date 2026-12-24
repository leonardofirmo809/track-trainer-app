import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Target } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getTrainingCriteria, saveTrainingCriteria } from "@/lib/training-criteria.functions";
import { CRITERIA_LIMITS, DEFAULT_CRITERIA, type Criteria } from "@/lib/training-match";

const FIELDS: { key: keyof Criteria; label: string; unit: string; help: string }[] = [
  {
    key: "donePercent",
    label: "Conta como feito a partir de",
    unit: "% do previsto",
    help: "Abaixo disso, o treino aparece como parcial.",
  },
  {
    key: "matchMin",
    label: "Ligar a corrida ao treino do dia: mínimo",
    unit: "% do previsto",
    help: "Corrida menor que isso não é ligada sozinha: o app pede para confirmar.",
  },
  {
    key: "matchMax",
    label: "Ligar a corrida ao treino do dia: máximo",
    unit: "% do previsto",
    help: "Corrida maior que isso também pede confirmação.",
  },
  {
    key: "paceTolerance",
    label: "Tolerância do ritmo médio",
    unit: "segundos por km",
    help: "Até essa diferença, para mais ou para menos, o ritmo está dentro do previsto.",
  },
];

export function TrainingCriteriaCard({ companyId }: { companyId: string }) {
  const qc = useQueryClient();
  const key = ["training-criteria", companyId];
  const { data, isPending, isError } = useQuery({
    queryKey: key,
    queryFn: () => getTrainingCriteria({ data: { companyId } }),
  });
  /** Só o que a pessoa mudou, como texto, para poder apagar e digitar de novo. */
  const [edited, setEdited] = useState<Partial<Record<keyof Criteria, string>>>({});
  const [saving, setSaving] = useState(false);

  const text = (k: keyof Criteria) => edited[k] ?? (data ? String(data[k]) : "");
  const invalid = (k: keyof Criteria) => {
    const n = Number(text(k));
    const [min, max] = CRITERIA_LIMITS[k];
    return text(k).trim() === "" || !Number.isInteger(n) || n < min || n > max;
  };
  const dirty = !!data && FIELDS.some((f) => text(f.key) !== String(data[f.key]));

  async function save() {
    setSaving(true);
    try {
      const criteria = Object.fromEntries(
        FIELDS.map((f) => [f.key, Number(text(f.key))]),
      ) as Criteria;
      await saveTrainingCriteria({ data: { companyId, criteria } });
      qc.setQueryData(key, criteria);
      setEdited({});
      for (const k of ["calendar", "training-results", "run-link"])
        void qc.invalidateQueries({ queryKey: [k] });
      toast.success("Critérios salvos.");
    } catch (e) {
      toast.error(
        e instanceof Response ? await e.text() : "Não foi possível salvar. Tente de novo.",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <Target className="size-4 text-muted-foreground" />
          <CardTitle className="text-base">Critérios dos treinos</CardTitle>
        </div>
        <CardDescription>
          Como o app avalia as corridas de todos os seus alunos. A mudança vale também para os
          resultados anteriores. Corridas já ligadas a um treino continuam ligadas.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {isPending ? (
          <p className="text-sm text-muted-foreground">Carregando…</p>
        ) : isError ? (
          <p role="alert" className="text-sm text-destructive">
            Não foi possível carregar os critérios. Atualize a página.
          </p>
        ) : (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            {FIELDS.map(({ key: k, label, unit, help }) => {
              const [min, max] = CRITERIA_LIMITS[k];
              const bad = invalid(k);
              return (
                <div key={k} className="space-y-1.5">
                  <Label htmlFor={`crit-${k}`}>{label}</Label>
                  <div className="flex items-center gap-2 text-sm">
                    <Input
                      id={`crit-${k}`}
                      type="number"
                      inputMode="numeric"
                      min={min}
                      max={max}
                      className="w-24"
                      value={text(k)}
                      aria-invalid={bad}
                      aria-describedby={`crit-${k}-help`}
                      onChange={(e) => setEdited({ ...edited, [k]: e.target.value })}
                    />
                    {unit}
                  </div>
                  <p
                    id={`crit-${k}-help`}
                    className={`text-xs ${bad ? "text-destructive" : "text-muted-foreground"}`}
                  >
                    {bad ? `Use um número inteiro de ${min} a ${max}.` : help}
                  </p>
                </div>
              );
            })}
            <div className="flex flex-wrap gap-2">
              <Button
                type="submit"
                disabled={saving || !dirty || FIELDS.some((f) => invalid(f.key))}
              >
                {saving ? "Salvando…" : "Salvar critérios"}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={saving}
                onClick={() =>
                  setEdited(
                    Object.fromEntries(FIELDS.map((f) => [f.key, String(DEFAULT_CRITERIA[f.key])])),
                  )
                }
              >
                Usar os padrões
              </Button>
            </div>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
