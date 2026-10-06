import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { toast } from "sonner";
import { BrandLogo } from "@/components/brand-logo";

export const Route = createFileRoute("/login")({ component: LoginPage });

// Detecta o erro "email not confirmed" do Supabase (código estável desde
// auth-js recente; a checagem por mensagem é só um fallback caso o código não
// venha preenchido). Único caso onde faz sentido oferecer reenvio: é o único
// caminho de criação de usuário do 8020Pace que exige confirmação de e-mail
// (autocadastro em /cadastro-corredor e /cadastro-treinador) — contas criadas
// por admin/convite de treinador já nascem confirmadas.
function isEmailNotConfirmedError(error: { code?: string; message: string }): boolean {
  return error.code === "email_not_confirmed" || /email not confirmed/i.test(error.message);
}

function LoginPage() {
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const [unconfirmedEmail, setUnconfirmedEmail] = useState<string | null>(null);

  const onResendConfirmation = async () => {
    if (!unconfirmedEmail) return;
    setResending(true);
    const { error } = await supabase.auth.resend({ type: "signup", email: unconfirmedEmail });
    setResending(false);
    if (error) return toast.error(error.message);
    toast.success("E-mail de confirmação reenviado. Verifique sua caixa de entrada (e o spam).");
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setUnconfirmedEmail(null);
    const { data: signIn, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      setLoading(false);
      if (isEmailNotConfirmedError(error)) {
        setUnconfirmedEmail(email);
        return toast.error(
          "Seu e-mail ainda não foi confirmado. Verifique sua caixa de entrada ou entre em contato com o suporte.",
        );
      }
      return toast.error(error.message);
    }
    const uid = signIn.user?.id;
    let dest = "/dashboard";
    if (uid) {
      const { data: roles } = await supabase.from("user_roles").select("role").eq("user_id", uid);
      const list = (roles ?? []).map((r) => r.role as string);
      if (list.length === 0) {
        const { data: app } = await supabase
          .from("coach_applications")
          .select("status, notes")
          .eq("user_id", uid)
          .maybeSingle();
        if (app?.status === "pending") {
          await supabase.auth.signOut();
          setLoading(false);
          return toast.info("Sua solicitação de treinador ainda está em análise. Você receberá um e-mail assim que for aprovada.");
        }
        if (app?.status === "rejected") {
          await supabase.auth.signOut();
          setLoading(false);
          return toast.error(app.notes ? `Cadastro recusado: ${app.notes}` : "Sua solicitação de treinador foi recusada.");
        }
      }
      if (list.includes("runner")) {
        const { data: prof } = await supabase.from("profiles").select("runner_onboarding_completed").eq("id", uid).maybeSingle();
        dest = prof?.runner_onboarding_completed ? "/corredor" : "/corredor/onboarding";
      }
    }
    setLoading(false);
    toast.success("Bem-vindo de volta!");
    navigate({ to: dest });
  };

  return (
    <div className="min-h-screen grid lg:grid-cols-2">
      <div className="hidden lg:flex flex-col justify-between p-12 bg-sidebar text-sidebar-foreground">
        <div className="flex items-center gap-2">
          <BrandLogo size={40} />
          <span className="font-display text-xl font-bold tracking-tight">
            <span>8020</span><span className="text-[oklch(0.78_0.18_45)]"> Pace</span>
          </span>
        </div>
        <div>
          <h1 className="text-4xl font-bold leading-tight">Prescrição inteligente para corredores.</h1>
          <p className="mt-4 text-sidebar-foreground/70 max-w-md">Gerencie seus alunos, registre testes e monte planilhas de 5KM, 10KM, 21KM e 42KM em um só lugar.</p>
        </div>
        <p className="text-xs text-sidebar-foreground/50">© {new Date().getFullYear()} 8020Pace</p>
      </div>
      <div className="flex items-center justify-center p-6">
        <Card className="w-full max-w-md">
          <CardHeader>
            <CardTitle className="text-2xl">Entrar</CardTitle>
            <CardDescription>Acesse sua conta de professor</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={onSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="email">Email</Label>
                <Input id="email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="password">Senha</Label>
                <Input id="password" type="password" required value={password} onChange={(e) => setPassword(e.target.value)} />
              </div>
              <Button type="submit" className="w-full" disabled={loading}>{loading ? "Entrando…" : "Entrar"}</Button>
              {unconfirmedEmail && (
                <div className="rounded-md border border-amber-300 bg-amber-50 dark:border-amber-900 dark:bg-amber-950 p-3 text-sm text-center space-y-2">
                  <p>Seu e-mail ainda não foi confirmado.</p>
                  <Button type="button" variant="outline" size="sm" disabled={resending} onClick={onResendConfirmation}>
                    {resending ? "Reenviando…" : "Reenviar e-mail de confirmação"}
                  </Button>
                </div>
              )}
              <div className="text-center">
                <Link to="/recuperar-senha" className="text-sm text-primary hover:underline">Esqueci minha senha</Link>
              </div>
              <p className="text-xs text-muted-foreground text-center">
                Acesso por convite (treinador). <Link to="/signup" className="text-primary font-medium hover:underline">Saiba mais</Link>
              </p>
              <p className="text-sm text-center pt-2 border-t">
                Ainda não tem conta? <Link to="/cadastro" className="text-primary font-semibold hover:underline">Criar conta</Link>
              </p>
            </form>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
