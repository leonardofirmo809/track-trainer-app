// Regras puras de consentimento Garmin. O dado só pode ser usado quando há
// consentimento ativo no 8020Pace E permissão concedida na Garmin.

export const GARMIN_PURPOSES = [
  "activities",
  "activity_details",
  "health",
  "workouts",
  "courses",
] as const;
export type GarminPurpose = (typeof GARMIN_PURPOSES)[number];

// Só pedimos o que o app vai usar. Saúde e percursos ficam de fora até existir
// uma função para eles.
export const GARMIN_OFFERED_PURPOSES = ["activities", "activity_details", "workouts"] as const;

/** Mudou o texto do consentimento na tela? Mude a versão. */
export const GARMIN_CONSENT_VERSION = "2026-12-24.1";

// Nomes conforme a especificação OAuth2 PKCE da Garmin (endpoint de permissões).
export const GARMIN_PERMISSION_FOR: Record<GarminPurpose, string> = {
  activities: "ACTIVITY_EXPORT",
  // Para a Garmin é a mesma permissão; a separação é nossa.
  activity_details: "ACTIVITY_EXPORT",
  health: "HEALTH_EXPORT",
  workouts: "WORKOUT_IMPORT",
  courses: "COURSE_IMPORT",
};

export type GarminConsent = { purpose: GarminPurpose; revokedAt: string | null };

export function allowedGarminPurposes(input: {
  connectionStatus: "connected" | "suspended" | "disconnected";
  permissions: readonly string[];
  consents: readonly GarminConsent[];
}): GarminPurpose[] {
  if (input.connectionStatus !== "connected") return [];
  return GARMIN_PURPOSES.filter(
    (purpose) =>
      input.permissions.includes(GARMIN_PERMISSION_FOR[purpose]) &&
      input.consents.some((c) => c.purpose === purpose && c.revokedAt === null),
  );
}
