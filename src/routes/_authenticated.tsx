import { createFileRoute, Outlet, Navigate, useLocation } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Activity, Menu, Lock } from "lucide-react";
import { SidebarProvider, SidebarTrigger, useSidebar } from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/app-sidebar";
import { Button } from "@/components/ui/button";
import { MobileBottomNav } from "@/components/mobile-bottom-nav";
import { useAuth } from "@/lib/auth-context";
import { GuardRolesCtx } from "@/lib/use-role";
import { supabase } from "@/integrations/supabase/client";

export const Route = createFileRoute("/_authenticated")({ component: Layout });

// Constantes de propósito: o <Navigate> navega de novo a cada objeto de props
// novo, e o useLocation() do Layout o redesenha durante a própria navegação.
// Criado dentro do Layout, vira um laço (erro #185 do React).
const TO_LOGIN = <Navigate to="/login" />;
const TO_ONBOARDING = <Navigate to="/onboarding" />;
const TO_RUNNER_HOME = <Navigate to="/corredor" />;

function Layout() {
  const { user, loading } = useAuth();
  const location = useLocation();
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() => {
    if (typeof window === "undefined") return true;
    return window.innerWidth >= 1024;
  });

  useEffect(() => {
    const mql = window.matchMedia("(min-width: 1024px)");
    const onChange = () => setSidebarOpen(mql.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  const guardQ = useQuery({
    queryKey: ["auth-guard", user?.id],
    enabled: !!user,
    staleTime: 0,
    gcTime: 60_000,
    queryFn: async () => {
      const [profileRes, rolesRes, accessRes] = await Promise.all([
        supabase.from("profiles").select("onboarding_completed, full_name, runner_onboarding_completed").eq("id", user!.id).maybeSingle(),
        supabase.from("user_roles").select("role").eq("user_id", user!.id),
        // Regra central de acesso: SECURITY DEFINER, resolvida inteiramente no
        // banco a partir de auth.uid() — nunca de uma company_id enviada pelo
        // cliente. Admin global nunca é bloqueado; coach (inclusive
        // coach+runner) via company_members; corredor puro via
        // students.company_id. Ver public.get_my_access_status().
        supabase.rpc("get_my_access_status").single(),
      ]);
      // Os três `error` precisam ser checados explicitamente — antes, só o
      // erro da RPC (via .single(), que lança sozinho) propagava; uma falha
      // técnica isolada em profiles/user_roles (rede, RLS mal configurada,
      // 500 pontual) tinha o `error` descartado silenciosamente pela
      // desestruturação, e a ausência de dado virava "sem role nenhuma" —
      // indistinguível de um usuário que legitimamente não tem role. Falha
      // de infraestrutura precisa sempre virar guardQ.isError, nunca "sem
      // acesso".
      if (profileRes.error) throw profileRes.error;
      if (rolesRes.error) throw rolesRes.error;
      if (accessRes.error) throw accessRes.error;
      const { data: profile } = profileRes;
      const { data: roles } = rolesRes;
      const { data: accessStatus } = accessRes;
      const roleList = (roles ?? []).map((r) => r.role as string);
      const isAdmin = roleList.includes("admin");
      const isCoach = roleList.includes("coach");
      const isRunner = roleList.includes("runner");
      const incomplete = !profile?.onboarding_completed || !profile?.full_name;
      return {
        isAdmin,
        isCoach,
        isRunner,
        needsOnboarding: !isAdmin && !isRunner && incomplete,
        needsRunnerOnboarding: isRunner && !profile?.runner_onboarding_completed,
        isBlocked: accessStatus?.is_blocked ?? false,
      };
    },
  });

  if (loading) return <div className="flex min-h-screen items-center justify-center text-muted-foreground">Carregando…</div>;
  if (!user) return TO_LOGIN;
  if (guardQ.isLoading) return <div className="flex min-h-screen items-center justify-center text-muted-foreground">Carregando…</div>;
  // Falha técnica real (rede, RPC, RLS mal configurada) — nunca "sem
  // role/acesso legítimo": nesse schema, ausência de role é sempre um
  // resultado bem-sucedido (array vazio / is_blocked=false), nunca um erro
  // de query. Renderiza em vez de navegar — nenhum redirect aqui, então
  // não há como isto virar um loop.
  if (guardQ.isError) {
    return <GuardError error={guardQ.error} isRetrying={guardQ.isFetching} onRetry={() => guardQ.refetch()} />;
  }
  if (guardQ.data?.needsOnboarding && location.pathname !== "/onboarding") {
    return TO_ONBOARDING;
  }
  // Empresa vencida/inativa: bloqueia TODA a área autenticada (nunca só a
  // UI — public.get_my_access_status() já nega o acesso no servidor via as
  // policies RESTRICTIVE em students/tests/training_plans; isto aqui é só a
  // tela). Nunca verdadeiro para admin global. Roda antes da checagem de
  // pure-runner de propósito: um corredor vinculado a empresa vencida deve
  // ver esta tela, não ser redirecionado para /corredor.
  if (guardQ.data?.isBlocked) return <AccessExpired />;
  // Block pure runners from coach/admin-only routes.
  // Admin and coach with runner role are not restricted.
  const isPureRunner =
    guardQ.data?.isRunner && !guardQ.data?.isAdmin && !guardQ.data?.isCoach;
  if (isPureRunner) {
    const p = location.pathname;
    const allowed =
      p.startsWith("/corredor") ||
      p.startsWith("/planilha-") ||
      p === "/calendario" ||
      p === "/resultados" ||
      p === "/resultados/revisar" ||
      p === "/teste-3km" ||
      p.startsWith("/teste-3km/") ||
      p === "/minha-conta" ||
      p.startsWith("/integracoes");
    if (!allowed) return TO_RUNNER_HOME;
  }

  return (
    <GuardRolesCtx.Provider value={{
      isAdmin: guardQ.data?.isAdmin ?? false,
      isCoach: guardQ.data?.isCoach ?? false,
      isRunner: guardQ.data?.isRunner ?? false,
    }}>
      <SidebarProvider
        open={sidebarOpen}
        onOpenChange={setSidebarOpen}
        style={{ "--sidebar-width": "240px", "--sidebar-width-icon": "64px" } as React.CSSProperties}
      >
        <div className="min-h-screen flex w-full bg-background">
          <AppSidebar />
          <div className="flex-1 flex flex-col min-w-0">
            <header className="h-14 flex items-center gap-3 border-b bg-card px-4 sticky top-0 z-30">
              <SidebarTrigger className="hidden md:inline-flex" />
              <div className="flex items-center gap-2 md:hidden">
                <div className="size-8 rounded-lg bg-primary grid place-items-center">
                  <Activity className="size-4 text-primary-foreground" />
                </div>
                <span className="font-display text-lg font-bold">8020Pace</span>
              </div>
              <div className="flex-1" />
              <MobileMenuButton />
            </header>
            <main className="flex-1 p-4 sm:p-6 lg:p-8 pb-20 md:pb-8">
              <Outlet />
            </main>
          </div>
          <MobileBottomNav />
        </div>
      </SidebarProvider>
    </GuardRolesCtx.Provider>
  );
}

function AccessExpired() {
  const { signOut } = useAuth();
  return (
    <div className="flex min-h-screen items-center justify-center p-6 bg-background">
      <div className="max-w-md text-center space-y-4">
        <div className="mx-auto size-14 rounded-full bg-destructive/10 flex items-center justify-center">
          <Lock className="size-7 text-destructive" />
        </div>
        <h1 className="text-xl font-semibold">Seu acesso está vencido.</h1>
        <p className="text-sm text-muted-foreground">
          Entre em contato com o responsável pela sua assinatura para renovar o acesso.
        </p>
        <Button variant="outline" onClick={() => void signOut()}>Sair</Button>
      </div>
    </div>
  );
}

// Falha técnica ao verificar acesso (rede, RPC, banco indisponível) — nunca
// disparada por um usuário legitimamente sem role, que é sempre um sucesso
// de query neste schema (ver comentário no queryFn acima). Deliberadamente
// não navega para lugar nenhum (sem redirect loop possível) e não faz
// signOut automático — um erro temporário de RPC não é motivo para
// desconectar alguém que só precisa tentar de novo. "Sair" fica como saída
// manual, igual à tela de AccessExpired, para o caso de o problema ser de
// sessão/autenticação e não de infraestrutura.
function GuardError({ error, isRetrying, onRetry }: { error: unknown; isRetrying: boolean; onRetry: () => void }) {
  const { signOut } = useAuth();
  const technical = extractTechnicalErrorInfo(error);
  return (
    <div className="flex min-h-screen items-center justify-center p-6 bg-background">
      <div className="max-w-md text-center space-y-4">
        <div className="mx-auto size-14 rounded-full bg-destructive/10 flex items-center justify-center">
          <Lock className="size-7 text-destructive" />
        </div>
        <h1 className="text-xl font-semibold">Não foi possível verificar seu acesso.</h1>
        <p className="text-sm text-muted-foreground">
          Houve uma falha técnica ao carregar suas permissões. Isso não significa que seu acesso foi removido — tente novamente.
        </p>
        {technical && (
          <p className="text-xs text-muted-foreground/70 font-mono break-all">{technical}</p>
        )}
        <div className="flex items-center justify-center gap-2">
          <Button onClick={onRetry} disabled={isRetrying}>{isRetrying ? "Tentando novamente…" : "Tentar novamente"}</Button>
          <Button variant="outline" onClick={() => void signOut()}>Sair</Button>
        </div>
      </div>
    </div>
  );
}

// Só extrai message/code para exibição/log — nunca o objeto de erro bruto
// (que poderia, em tese, carregar cabeçalhos/detalhes internos de uma
// resposta). Também loga no console para diagnóstico técnico, sempre a
// partir dos mesmos campos sanitizados.
function extractTechnicalErrorInfo(error: unknown): string | null {
  if (!error) return null;
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : null;
  const code = (error as { code?: string } | undefined)?.code;
  const info = [code, message].filter(Boolean).join(": ");
  if (info) console.error("[_authenticated] guardQ falhou:", { code, message });
  return info || null;
}

function MobileMenuButton() {
  const { setOpenMobile } = useSidebar();
  return (
    <Button variant="ghost" size="icon" className="md:hidden" aria-label="Abrir menu" onClick={() => setOpenMobile(true)}>
      <Menu />
    </Button>
  );
}
