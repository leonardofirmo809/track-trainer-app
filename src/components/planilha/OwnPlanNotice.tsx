import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import type { useOwnStudent } from "@/lib/use-own-student";

/** No lugar do seletor de aluno, para o corredor. Some quando está tudo certo. */
export function OwnPlanNotice({ own }: { own: ReturnType<typeof useOwnStudent> }) {
  if (own.studentId) return null;
  return (
    <Card>
      <CardContent className="space-y-3 pt-6 text-sm text-muted-foreground">
        {own.loading ? (
          <p role="status">Carregando sua planilha…</p>
        ) : own.failed ? (
          <p role="alert">Não foi possível carregar sua planilha. Recarregue a página.</p>
        ) : (
          <>
            <p>Você ainda não montou sua planilha.</p>
            <Button asChild>
              <Link to="/corredor/onboarding">Montar minha planilha</Link>
            </Button>
          </>
        )}
      </CardContent>
    </Card>
  );
}
