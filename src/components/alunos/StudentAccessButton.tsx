import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, MessageCircle, Smartphone } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { errorText } from "@/lib/error-text";
import { createStudentInvite, getStudentAccess } from "@/lib/student-invites.functions";

/** Na ficha do aluno: convida para o app ou mostra que ele já tem acesso. */
export function StudentAccessButton({
  studentId,
  fullName,
  email,
}: {
  studentId: string;
  fullName: string;
  email: string | null;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const { data: access } = useQuery({
    // O e-mail entra na chave: editar a ficha atualiza o aviso.
    queryKey: ["student-access", studentId, email],
    queryFn: () => getStudentAccess({ data: { studentId } }),
    retry: false,
  });
  if (!access) return null;
  if (access.hasLogin)
    return (
      <Badge variant="outline" className="border-emerald-500 text-emerald-600">
        <Smartphone className="mr-1 size-3" /> Usa o app
      </Badge>
    );

  const blocked = !access.email
    ? "Cadastre o e-mail do aluno em Editar antes de convidar."
    : !access.inCompany && !access.joinCompany
      ? "Para usar o app, o aluno precisa estar em uma assessoria ativa, e você precisa ter permissão para gerenciar alunos nela."
      : null;

  async function generate() {
    setWorking(true);
    try {
      const { token } = await createStudentInvite({ data: { studentId } });
      // Depois do #: o navegador não envia o token ao servidor ao abrir o link.
      setLink(`${window.location.origin}/convite-aluno#${token}`);
      await qc.invalidateQueries({ queryKey: ["student-access", studentId] });
    } catch (e) {
      toast.error(await errorText(e, "Não foi possível gerar o convite."));
    } finally {
      setWorking(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(link!);
      toast.success("Link copiado.");
    } catch {
      toast.error("Não foi possível copiar. Selecione o link e copie.");
    }
  }

  const message = `Oi, ${fullName.trim().split(/\s+/)[0]}! Sua planilha de corrida está no 8020Pace. Crie sua senha por este link, que vale por 14 dias: ${link}`;

  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        <Smartphone className="mr-1 size-3.5" /> Convidar para o app
      </Button>
      <Dialog
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) setLink(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Convidar para o app</DialogTitle>
            <DialogDescription>
              O aluno cria a própria senha e já entra na ficha e na planilha dele.
            </DialogDescription>
          </DialogHeader>
          {blocked ? (
            <p role="alert" className="text-sm text-muted-foreground">
              {blocked}
            </p>
          ) : link ? (
            <div className="space-y-3">
              <Input
                readOnly
                aria-label="Link do convite"
                value={link}
                onFocus={(e) => e.target.select()}
              />
              <div className="grid gap-2 sm:grid-cols-2">
                <Button asChild>
                  <a
                    href={`https://wa.me/?text=${encodeURIComponent(message)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <MessageCircle /> Enviar por WhatsApp
                  </a>
                </Button>
                <Button variant="outline" onClick={copy}>
                  <Copy /> Copiar link
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Mande só para o aluno: quem abrir este link pode criar a senha dele. Vale por 14
                dias e para um único uso.
              </p>
            </div>
          ) : (
            <div className="space-y-3 text-sm">
              <p>
                O acesso será criado com o e-mail <strong>{access.email}</strong>. Confira se é o do
                aluno.
              </p>
              {access.joinCompany && (
                <p className="rounded-md border bg-muted/40 p-3">
                  Este aluno ainda não está em uma assessoria. Ao gerar o convite, ele passa a fazer
                  parte de <strong>{access.joinCompany}</strong>, e a equipe dela poderá ver a
                  ficha.
                </p>
              )}
              <p className="text-muted-foreground">Gerar um novo link cancela o anterior.</p>
              <Button className="w-full" onClick={generate} disabled={working}>
                {working ? "Gerando…" : "Gerar link do convite"}
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
