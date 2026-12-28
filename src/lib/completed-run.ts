// Uma corrida feita, venha de onde vier. As regras do 8020Pace (vínculo, cumprimento,
// comparação e resultados) usam só isto; o que é de um fabricante fica na integração.
export type CompletedRun = {
  id: string;
  date: string;
  durationSeconds: number;
  distanceMeters: number | null;
  avgHeartRate: number | null;
  manual: boolean;
  /** Modelo do relógio; nulo quando não veio ou quem vê não pode saber. */
  device?: string | null;
  /** Na tela Resultados, quando quem vê pode saber. */
  startedAt?: string;
  utcOffset?: number | null;
  type?: string;
};
