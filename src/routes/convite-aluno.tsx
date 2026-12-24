import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { BrandLogo } from "@/components/brand-logo";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorText } from "@/lib/error-text";
import {
  activateStudentInvite,
  getStudentInvite,
  linkStudentInvite,
} from "@/lib/student-invites.functions";

export const Route = createFileRoute("/convite-aluno")({ component: StudentInvitePage });

type Invite = Awaited<ReturnType<typeof getStudentInvite>>;

function StudentInvitePage() {
  const [token, setToken] = useState("");
  const [invite, setInvite] = useState<Invite | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Já existe conta com este e-mail: em vez de criar senha, usa a atual.
  const [hasAccount, setHasAccount] = useState(false);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [adult, setAdult] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    // O token vem depois do # e por isso só existe no navegador.
    const value = window.location.hash.slice(1);
    if (!value) return setError("Link incompleto. Peça um novo ao seu treinador.");
    setToken(value);
    getStudentInvite({ data: { token: value } })
      .then(setInvite)
      .catch(async (e) => setError(await errorText(e, "Não foi possível validar o convite.")));
  }, []);

  async function onSubmit(ev: FormEvent) {
    ev.preventDefault();
    if (!invite) return;
    if (!adult) return void toast.error("O acesso ao app é só para maiores de 18 anos.");
    if (!hasAccount && password !== confirm) return void toast.error("As senhas não conferem.");
    setSubmitting(true);
    try {
      if (!hasAccount) {
        const { result } = await activateStudentInvite({ data: { token, password } });
        if (result === "account_exists") {
          setHasAccount(true);
          setPassword("");
          return;
        }
      }
      const { error: signInError } = await supabase.auth.signInWithPassword({
        email: invite.email,
        password,
      });
      if (signInError)
        return void toast.error(
          hasAccount
            ? "Senha incorreta. Tente de novo."
            : "Conta criada! Entre com seu e-mail e senha.",
        );
      if (hasAccount) await linkStudentInvite({ data: { token } });
      // Recarrega para não aproveitar nada de outra sessão deste navegador.
      window.location.replace("/corredor");
    } catch (e) {
      toast.error(await errorText(e, "Não foi possível ativar o acesso."));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-6 p-6">
      <div className="flex items-center gap-2">
        <BrandLogo size={40} />
        <span className="font-display text-xl font-bold">8020Pace</span>
      </div>
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle className="text-2xl">
            {invite ? `Oi, ${invite.fullName.trim().split(/\s+/)[0]}!` : "Convite do treinador"}
          </CardTitle>
          <CardDescription>
            {invite?.companyName
              ? `${invite.companyName} convidou você para acompanhar sua planilha no app.`
              : "Acompanhe sua planilha de corrida no app."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {error ? (
            <div className="space-y-4">
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
              <Link to="/login" className="text-sm text-primary hover:underline">
                Ir para o login
              </Link>
            </div>
          ) : !invite ? (
            <p role="status" className="flex items-center gap-2 text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Validando convite…
            </p>
          ) : (
            <form onSubmit={onSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="email">Seu e-mail de acesso</Label>
                <Input
                  id="email"
                  type="email"
                  autoComplete="username"
                  value={invite.email}
                  readOnly
                />
              </div>
              {hasAccount && (
                <p role="status" className="rounded-md border bg-muted/40 p-3 text-sm">
                  Você já tem uma conta com este e-mail. Digite a senha dela para ligar à sua
                  planilha.
                </p>
              )}
              <div className="space-y-2">
                <Label htmlFor="password">
                  {hasAccount ? "Sua senha atual" : "Crie uma senha (mínimo 8 caracteres)"}
                </Label>
                <Input
                  id="password"
                  type="password"
                  required
                  minLength={hasAccount ? undefined : 8}
                  maxLength={72}
                  autoComplete={hasAccount ? "current-password" : "new-password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>
              {!hasAccount && (
                <div className="space-y-2">
                  <Label htmlFor="confirm">Repita a senha</Label>
                  <Input
                    id="confirm"
                    type="password"
                    required
                    autoComplete="new-password"
                    value={confirm}
                    onChange={(e) => setConfirm(e.target.value)}
                  />
                </div>
              )}
              <div className="flex items-start gap-3">
                <Checkbox
                  id="adult"
                  checked={adult}
                  onCheckedChange={(on) => setAdult(on === true)}
                />
                <Label htmlFor="adult" className="leading-snug">
                  Tenho 18 anos ou mais.
                </Label>
              </div>
              <Button type="submit" className="w-full" disabled={submitting}>
                {submitting
                  ? "Aguarde…"
                  : hasAccount
                    ? "Entrar e ligar minha planilha"
                    : "Criar meu acesso"}
              </Button>
              {hasAccount && (
                <p className="text-xs text-muted-foreground">
                  Esqueceu a senha? Recupere na tela de login e depois abra este link de novo.
                </p>
              )}
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
