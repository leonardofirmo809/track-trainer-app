// Contas próprias são só para maiores de 18 anos (Política de Privacidade, seção 14).

export type AgeGroup = "adult" | "minor" | "unknown";

export const ADULTS_ONLY_GARMIN = "A conexão com a Garmin é só para maiores de 18 anos.";

export const todayInBrazil = () =>
  new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });

/**
 * `birthDate` no formato AAAA-MM-DD. Sem data válida retorna "unknown": quem
 * chama deve pedir a data ou recusar, nunca presumir maioridade.
 */
export function ageGroup(birthDate: string | null, today: string): AgeGroup {
  const parse = (value: string | null) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? "");
    if (!m) return null;
    const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCMonth() === month - 1 && date.getUTCDate() === day
      ? { year, monthDay: month * 100 + day }
      : null;
  };
  const birth = parse(birthDate);
  const now = parse(today);
  if (!birth || !now) return "unknown";
  const age = now.year - birth.year - (now.monthDay < birth.monthDay ? 1 : 0);
  if (age < 0) return "unknown";
  return age >= 18 ? "adult" : "minor";
}
