// Regra pura: quando o atleta com login NÃO pode mexer na própria planilha.
// Com treinador atribuído, a prescrição é do treinador e o atleta só lê. A
// mesma regra existe na RLS (20261222090000_restrict_athlete_self_write.sql).

export const ATHLETE_PLAN_LOCKED_MESSAGE =
  "Esta planilha é definida pelo seu treinador. Fale com ele para pedir ajustes.";

export function isPlanLockedForAthlete(input: {
  student: { user_id: string | null; coach_id: string | null };
  viewerId: string;
  /** O mesmo usuário também tem acesso de equipe (admin, membro com permissão de treino). */
  hasStaffAccess: boolean;
}): boolean {
  const { student, viewerId, hasStaffAccess } = input;
  if (student.user_id !== viewerId) return false;
  return student.coach_id !== null && student.coach_id !== viewerId && !hasStaffAccess;
}
