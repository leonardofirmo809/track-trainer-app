// Pure, dependency-free by design — same convention as company-plan.ts.
// previewRenewal() is a SHARED VOCABULARY for the "Renovar acesso" dialog to
// show "vencimento atual / período escolhido / novo vencimento calculado"
// before confirmation — it is not the authority. renew_company_access (RPC)
// recomputes the same math server-side, from the expires_at it reads inside
// its own transaction (with a row lock), never from a value sent by the
// client. Keep this file free of imports.

export const BILLING_CYCLE_VALUES = ["monthly", "quarterly", "semiannual", "annual"] as const;
export type BillingCycle = (typeof BILLING_CYCLE_VALUES)[number];

export const BILLING_CYCLE_LABEL: Record<BillingCycle, string> = {
  monthly: "Mensal",
  quarterly: "Trimestral",
  semiannual: "Semestral",
  annual: "Anual",
};

export const BILLING_CYCLE_MONTHS: Record<BillingCycle, number> = {
  monthly: 1,
  quarterly: 3,
  semiannual: 6,
  annual: 12,
};

export function addBillingCycle(base: Date, cycle: BillingCycle): Date {
  const d = new Date(base);
  d.setUTCMonth(d.getUTCMonth() + BILLING_CYCLE_MONTHS[cycle]);
  return d;
}

export interface RenewalPreview {
  /** The date the new period is added on top of: `now` if already expired, the current expiry otherwise. */
  baseDate: Date;
  wasExpired: boolean;
  newExpiresAt: Date;
}

/**
 * Renewal math preview only (display purposes). Rule: still active -> add the
 * chosen period to the current expiry; already expired -> add it to `now`
 * instead. The chosen cycle may differ from the one currently on the company.
 */
export function previewRenewal(currentExpiresAt: Date, cycle: BillingCycle, now: Date = new Date()): RenewalPreview {
  const wasExpired = currentExpiresAt.getTime() <= now.getTime();
  const baseDate = wasExpired ? now : currentExpiresAt;
  return { baseDate, wasExpired, newExpiresAt: addBillingCycle(baseDate, cycle) };
}
