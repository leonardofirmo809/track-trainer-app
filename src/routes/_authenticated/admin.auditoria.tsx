import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { auditCoachProvisioning, type CoachProvisioningFinding } from "@/lib/admin-coach-audit.functions";
import { toast } from "sonner";

export const Route = createFileRoute("/_authenticated/admin/auditoria")({ component: AuditPage });

interface Row {
  id: string;
  event_type: string;
  target_email: string | null;
  actor_id: string | null;
  created_at: string;
}

const LABEL: Record<string, { text: string; variant?: "default" | "secondary" | "outline" | "destructive" }> = {
  invite_created: { text: "Convite criado", variant: "secondary" },
  invite_accepted: { text: "Convite aceito" },
  invite_revoked: { text: "Convite revogado", variant: "destructive" },
  invite_resent: { text: "Convite reenviado", variant: "outline" },
  coach_created_manual: { text: "Conta criada manualmente" },
  coach_provisioning_attempt: { text: "Provisionamento de treinador", variant: "secondary" },
};

const FINDING_LABEL: Record<string, string> = {
  profile_missing: "Perfil ausente",
  coach_role_missing: "Role coach ausente",
  application_not_approved: "Candidatura não aprovada",
  company_missing: "Sem empresa",
  duplicate_membership: "Mais de um vínculo de empresa",
  company_not_found: "Vínculo aponta para empresa inexistente",
  membership_role_not_owner: "Vínculo não é owner",
  membership_permissions_incomplete: "Permissões de empresa incompletas",
  email_not_confirmed: "E-mail não confirmado",
};

function AuditPage() {
  const [rows, setRows] = useState<Row[]>([]);
  const [actors, setActors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);

  const auditFn = useServerFn(auditCoachProvisioning);
  const [findings, setFindings] = useState<CoachProvisioningFinding[] | null>(null);
  const [findingsLoading, setFindingsLoading] = useState(false);

  useEffect(() => {
    (async () => {
      const { data } = await supabase
        .from("admin_audit_log")
        .select("id, event_type, target_email, actor_id, created_at")
        .order("created_at", { ascending: false })
        .limit(200);
      const r = (data ?? []) as Row[];
      setRows(r);
      const ids = Array.from(new Set(r.map((x) => x.actor_id).filter(Boolean) as string[]));
      if (ids.length) {
        const { data: profs } = await supabase.from("profiles").select("id, full_name").in("id", ids);
        const map: Record<string, string> = {};
        (profs ?? []).forEach((p: { id: string; full_name: string | null }) => { map[p.id] = p.full_name ?? "—"; });
        setActors(map);
      }
      setLoading(false);
    })();
  }, []);

  // Somente sob demanda — diagnóstico separado de correção, nunca corrige
  // nada sozinho. Achados fixáveis (e-mail pendente, empresa ausente) são
  // corrigidos pelo botão "Verificar/reparar provisionamento" na tela
  // Administração → Usuários; achados estruturais (owner errado, vínculo
  // duplicado) exigem reparo manual deliberado.
  const runDiagnostic = async () => {
    setFindingsLoading(true);
    try {
      const result = await auditFn();
      setFindings(result);
      if (result.length === 0) toast.success("Nenhuma inconsistência encontrada.");
    } catch (e) {
      const msg = e instanceof Response ? await e.text() : e instanceof Error ? e.message : "Erro";
      toast.error(msg);
    } finally {
      setFindingsLoading(false);
    }
  };

  return (
    <div className="space-y-6 max-w-6xl">
      <div>
        <h1 className="text-3xl font-display font-bold">Auditoria</h1>
        <p className="text-muted-foreground">Histórico de eventos administrativos.</p>
      </div>
      <Card>
        <CardHeader className="flex-row items-start justify-between gap-4">
          <div>
            <CardTitle>Diagnóstico de provisionamento de treinadores</CardTitle>
            <CardDescription>
              Somente leitura — verifica e-mail, role, perfil, candidatura e empresa de todo treinador. Não corrige nada automaticamente.
            </CardDescription>
          </div>
          <Button onClick={runDiagnostic} disabled={findingsLoading} variant="outline">
            {findingsLoading ? "Verificando…" : "Rodar diagnóstico"}
          </Button>
        </CardHeader>
        <CardContent>
          {findings === null ? (
            <p className="text-muted-foreground text-sm">Clique em "Rodar diagnóstico" para verificar todos os treinadores.</p>
          ) : findings.length === 0 ? (
            <p className="text-muted-foreground text-sm">Nenhuma inconsistência encontrada.</p>
          ) : (
            <div className="-mx-2 sm:mx-0 overflow-x-auto"><Table className="min-w-[640px]">
              <TableHeader>
                <TableRow>
                  <TableHead>Treinador</TableHead>
                  <TableHead>Achado</TableHead>
                  <TableHead>Detalhe</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {findings.map((f, i) => (
                  <TableRow key={`${f.userId}-${f.findingCode}-${i}`}>
                    <TableCell className="font-medium">{f.fullName ?? f.email ?? f.userId}</TableCell>
                    <TableCell><Badge variant="destructive">{FINDING_LABEL[f.findingCode] ?? f.findingCode}</Badge></TableCell>
                    <TableCell className="text-muted-foreground text-xs font-mono">{JSON.stringify(f.detail)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table></div>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Eventos</CardTitle>
          <CardDescription>{rows.length} registro(s)</CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? <p className="text-muted-foreground">Carregando…</p> : rows.length === 0 ? (
            <p className="text-muted-foreground">Nenhum evento registrado.</p>
          ) : (
            <div className="-mx-2 sm:mx-0 overflow-x-auto"><Table className="min-w-[640px]">
              <TableHeader>
                <TableRow>
                  <TableHead>Quando</TableHead>
                  <TableHead>Evento</TableHead>
                  <TableHead>Alvo</TableHead>
                  <TableHead>Por</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => {
                  const lbl = LABEL[r.event_type] ?? { text: r.event_type };
                  return (
                    <TableRow key={r.id}>
                      <TableCell className="text-muted-foreground whitespace-nowrap">{new Date(r.created_at).toLocaleString("pt-BR")}</TableCell>
                      <TableCell><Badge variant={lbl.variant ?? "default"}>{lbl.text}</Badge></TableCell>
                      <TableCell>{r.target_email ?? "—"}</TableCell>
                      <TableCell>{r.actor_id ? (actors[r.actor_id] ?? "—") : "—"}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table></div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
