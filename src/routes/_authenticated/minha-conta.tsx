import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Building2 } from "lucide-react";
import { toast } from "sonner";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth-context";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getMyCompany, updateMyCompanyName } from "@/lib/company-settings.functions";
import { ChangePasswordCard } from "@/components/account/ChangePasswordCard";
import { TrainingCriteriaCard } from "@/components/account/TrainingCriteriaCard";
import { GarminCard } from "@/components/integracoes/GarminCard";

export const Route = createFileRoute("/_authenticated/minha-conta")({
  // Resultado da conexão Garmin, vindo do callback do servidor.
  validateSearch: (s: Record<string, unknown>): { garmin?: string } =>
    typeof s.garmin === "string" ? { garmin: s.garmin } : {},
  component: MinhaConta,
});

// ── CompanyCard ───────────────────────────────────────────────────────────────
//
// Só é renderizado (pelo caller) quando getMyCompany retorna uma empresa —
// ou seja, só para quem é owner de alguma empresa. Único campo editável é o
// nome: plano e slug não aparecem como campos de formulário nesta tela, só
// como informação somente-leitura, e updateMyCompanyName (server fn) nem
// aceita esses campos.

function CompanyCard({ company }: { company: { id: string; name: string; slug: string | null } }) {
  const qc = useQueryClient();
  const updateName = useServerFn(updateMyCompanyName);
  const [name, setName] = useState(company.name);
  const [saving, setSaving] = useState(false);

  // Mantém o campo em sincronia se a query for refeita com um nome mais
  // recente (ex.: outra aba salvou uma alteração).
  useEffect(() => setName(company.name), [company.name]);

  const dirty = name.trim() !== company.name;

  async function handleSave() {
    const trimmed = name.trim();
    if (trimmed.length < 2) {
      toast.error("O nome da empresa deve ter ao menos 2 caracteres.");
      return;
    }
    setSaving(true);
    try {
      await updateName({ data: { companyId: company.id, name: trimmed } });
      toast.success("Nome da empresa atualizado.");
      await qc.invalidateQueries({ queryKey: ["my-company"] });
    } catch (e) {
      const msg = e instanceof Response ? await e.text() : e instanceof Error ? e.message : "Erro ao salvar.";
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <Building2 className="size-4 text-muted-foreground" />
          <CardTitle className="text-base">Empresa</CardTitle>
        </div>
        <CardDescription>
          Nome exibido para seus alunos e nas suas planilhas. Alterar aqui não muda seu nome pessoal.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="company-name">Nome da empresa</Label>
          <Input id="company-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
        </div>
        {company.slug && (
          <p className="text-xs text-muted-foreground">
            Identificador (slug): <span className="font-mono">{company.slug}</span> — não muda ao renomear a empresa.
          </p>
        )}
        <Button onClick={() => void handleSave()} disabled={saving || !dirty}>
          {saving ? "Salvando…" : "Salvar nome"}
        </Button>
      </CardContent>
    </Card>
  );
}

// ── MinhaConta ────────────────────────────────────────────────────────────────

function MinhaConta() {
  const { user } = useAuth();
  const { garmin: garminOutcome } = Route.useSearch();
  const myCompanyQ = useQuery({
    queryKey: ["my-company"],
    queryFn: () => getMyCompany(),
    staleTime: 30_000,
  });

  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h1 className="text-3xl font-display font-bold">Minha conta</h1>
        <p className="text-muted-foreground text-sm mt-1">{user?.email}</p>
      </div>

      {/* Empresa — visível somente para quem é owner de alguma empresa */}
      {myCompanyQ.data && <CompanyCard company={myCompanyQ.data} />}
      {myCompanyQ.data && <TrainingCriteriaCard companyId={myCompanyQ.data.id} />}

      <GarminCard outcome={garminOutcome} />

      {user?.email && <ChangePasswordCard email={user.email} />}
    </div>
  );
}
