import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { KeyRound, Building2 } from "lucide-react";
import { toast } from "sonner";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth-context";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getMyCompany, updateMyCompanyName } from "@/lib/company-settings.functions";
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
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<{ password?: string; confirm?: string }>({});

  const myCompanyQ = useQuery({
    queryKey: ["my-company"],
    queryFn: () => getMyCompany(),
    staleTime: 30_000,
  });

  function validate() {
    const e: { password?: string; confirm?: string } = {};
    if (password.length < 8) e.password = "A senha deve ter no mínimo 8 caracteres.";
    if (password !== confirm) e.confirm = "As senhas não coincidem.";
    setErrors(e);
    return Object.keys(e).length === 0;
  }

  async function handleSubmit(ev: React.FormEvent) {
    ev.preventDefault();
    if (!validate()) return;
    setSaving(true);
    const { error } = await supabase.auth.updateUser({ password });
    setSaving(false);
    if (error) {
      toast.error("Erro ao alterar senha: " + error.message);
    } else {
      toast.success("Senha alterada com sucesso!");
      setPassword("");
      setConfirm("");
      setErrors({});
    }
  }

  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h1 className="text-3xl font-display font-bold">Minha conta</h1>
        <p className="text-muted-foreground text-sm mt-1">{user?.email}</p>
      </div>

      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <KeyRound className="size-4 text-muted-foreground" />
            <CardTitle className="text-base">Alterar senha</CardTitle>
          </div>
          <CardDescription>Nova senha com no mínimo 8 caracteres.</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="password">Nova senha</Label>
              <Input
                id="password"
                type="password"
                placeholder="••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="new-password"
              />
              {errors.password && (
                <p className="text-sm text-destructive">{errors.password}</p>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="confirm">Confirmar nova senha</Label>
              <Input
                id="confirm"
                type="password"
                placeholder="••••••••"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                autoComplete="new-password"
              />
              {errors.confirm && (
                <p className="text-sm text-destructive">{errors.confirm}</p>
              )}
            </div>
            <Button type="submit" disabled={saving}>
              {saving ? "Salvando…" : "Salvar senha"}
            </Button>
          </form>
        </CardContent>
      </Card>

      {/* Empresa — visível somente para quem é owner de alguma empresa */}
      {myCompanyQ.data && <CompanyCard company={myCompanyQ.data} />}

      <GarminCard outcome={garminOutcome} />
    </div>
  );
}
