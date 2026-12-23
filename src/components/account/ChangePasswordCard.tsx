import { useState, type FormEvent } from "react";
import { KeyRound } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";

const EMPTY = { current: "", password: "", confirm: "" };
type Field = keyof typeof EMPTY;

const FIELDS: { id: Field; label: string; autoComplete: string }[] = [
  { id: "current", label: "Senha atual", autoComplete: "current-password" },
  { id: "password", label: "Nova senha", autoComplete: "new-password" },
  { id: "confirm", label: "Confirmar nova senha", autoComplete: "new-password" },
];

/**
 * Fechado por padrão e com a senha atual: aberto na mesma tela da Garmin, o
 * formulário era salvo sem querer e a pessoa perdia o acesso.
 */
export function ChangePasswordCard({ email }: { email: string }) {
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState(EMPTY);
  const [errors, setErrors] = useState<Partial<typeof EMPTY>>({});
  const [saving, setSaving] = useState(false);

  function close() {
    setOpen(false);
    setValues(EMPTY);
    setErrors({});
  }

  async function save() {
    const { current, password, confirm } = values;
    const found: Partial<typeof EMPTY> = {};
    if (!current) found.current = "Digite a senha que você usa hoje.";
    if (password.length < 8) found.password = "A senha deve ter no mínimo 8 caracteres.";
    else if (password === current) found.password = "Escolha uma senha diferente da atual.";
    if (password !== confirm) found.confirm = "As senhas não coincidem.";
    setErrors(found);
    if (Object.keys(found).length > 0) return;

    // Confere a senha atual entrando de novo na mesma conta.
    const check = await supabase.auth.signInWithPassword({ email, password: current });
    if (check.error) {
      if (check.error.code === "invalid_credentials")
        setErrors({ current: "Senha atual incorreta." });
      else toast.error("Não foi possível conferir a senha atual. Tente novamente em instantes.");
      return;
    }
    const { error } = await supabase.auth.updateUser({ password });
    if (error) {
      toast.error("Não foi possível alterar a senha: " + error.message);
      return;
    }
    toast.success("Senha alterada. Use a nova senha no próximo acesso.");
    close();
  }

  // A página "Esqueci minha senha" manda quem já entrou de volta ao início.
  async function sendReset() {
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}/nova-senha`,
    });
    if (error) {
      toast.error("Não foi possível enviar o e-mail. Tente novamente em alguns minutos.");
      return;
    }
    toast.success(`Enviamos para ${email} um link para criar uma nova senha.`);
    close();
  }

  async function run(action: () => Promise<void>) {
    setSaving(true);
    try {
      await action();
    } catch {
      toast.error("Algo deu errado. Tente novamente.");
    } finally {
      setSaving(false);
    }
  }

  function handleSubmit(ev: FormEvent) {
    ev.preventDefault();
    void run(save);
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <KeyRound className="size-4 text-muted-foreground" />
          <CardTitle className="text-base">Senha de acesso</CardTitle>
        </div>
        <CardDescription>A senha que você usa para entrar no 8020Pace.</CardDescription>
      </CardHeader>
      <CardContent>
        {!open ? (
          <Button variant="outline" onClick={() => setOpen(true)}>
            Alterar senha
          </Button>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            {FIELDS.map(({ id, label, autoComplete }) => (
              <div key={id} className="space-y-1.5">
                <Label htmlFor={`senha-${id}`}>{label}</Label>
                <Input
                  id={`senha-${id}`}
                  type="password"
                  value={values[id]}
                  onChange={(e) => setValues((v) => ({ ...v, [id]: e.target.value }))}
                  autoComplete={autoComplete}
                  aria-invalid={!!errors[id]}
                />
                {errors[id] && <p className="text-sm text-destructive">{errors[id]}</p>}
              </div>
            ))}
            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" disabled={saving}>
                {saving ? "Salvando…" : "Salvar nova senha"}
              </Button>
              <Button type="button" variant="ghost" disabled={saving} onClick={close}>
                Cancelar
              </Button>
              <Button
                type="button"
                variant="link"
                disabled={saving}
                onClick={() => void run(sendReset)}
              >
                Esqueci a senha atual
              </Button>
            </div>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
