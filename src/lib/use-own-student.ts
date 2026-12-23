import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth-context";
import { getRunnerOverview } from "@/lib/runner.functions";
import { useGuardRoles } from "@/lib/use-role";

/**
 * Corredor vendo a própria planilha: não escolhe aluno. Quem também é treinador
 * ou admin só entra neste modo quando abre a planilha pela área do corredor,
 * que passa o próprio id em ?aluno=.
 */
export function useOwnStudent(aluno: string | undefined) {
  const { user } = useAuth();
  const { isAdmin, isCoach, isRunner } = useGuardRoles();
  const fetchOverview = useServerFn(getRunnerOverview);
  const query = useQuery({
    queryKey: ["runner-overview", user?.id],
    queryFn: () => fetchOverview(),
    enabled: isRunner && !!user,
  });
  const studentId = query.data?.student?.id ?? "";
  return {
    self: isRunner && ((!isAdmin && !isCoach) || (!!aluno && aluno === studentId)),
    studentId,
    failed: query.isError,
    loading: query.isPending || (!studentId && query.isFetching),
  };
}
