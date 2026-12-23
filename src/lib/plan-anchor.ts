/**
 * Segunda-feira (meia-noite local) da semana em que o plano começa.
 * Só a data ("2026-12-21") seria lida em UTC e, no Brasil, cairia no dia anterior:
 * um plano iniciado na segunda ganharia uma semana.
 */
export function planAnchorMonday(start: string): Date {
  const d = new Date(start.length === 10 ? `${start}T00:00:00` : start);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}
