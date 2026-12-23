// Regra pura: o corredor recebe um plano (bloco de 4 semanas) por vez.
// payload.currentPhase é o plano atual e também o último liberado. Sem treinador,
// o próximo abre quando o corredor conclui o atual; com treinador, é ele quem escolhe.

export const planCount = (planType: string | null | undefined) =>
  planType === "21km" || planType === "42km" ? 5 : 4;

export function releasedPhase(payload: unknown, planType: string | null | undefined): number {
  const v = (payload as { currentPhase?: unknown } | null | undefined)?.currentPhase;
  return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= planCount(planType) ? v : 1;
}

/** Salvar a configuração não pode mudar o plano atual do próprio atleta. */
export function phaseToSave(input: {
  isAthlete: boolean;
  payload: unknown;
  planType: string;
  requested: number;
}): number {
  return input.isAthlete ? releasedPhase(input.payload, input.planType) : input.requested;
}

/** O plano novo começa na segunda-feira: hoje, se já for segunda, ou a próxima. */
export function nextPlanStart(today: string): string {
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + ((8 - d.getUTCDay()) % 7));
  return d.toISOString().slice(0, 10);
}
