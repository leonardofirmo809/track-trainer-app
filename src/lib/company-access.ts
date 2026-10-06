// Pure, dependency-free by design — same convention as company-plan.ts.
// Single canonical definition of "is this company's access active" for the
// TS layer (company-permissions.server.ts) and for display (admin.empresas.tsx
// status badge). This does NOT enforce anything by itself — the real,
// untrusted-client-proof enforcement lives in the database: the
// company_access_active()/student_company_access_active() SQL functions
// (used by RLS) and the RESTRICTIVE policies on students/tests/training_plans.
// This mirrors the existing split between training-plan-access.ts (TS) and
// company_plan_allows_new_training_plan (SQL) for the plan-tier gate.

export interface CompanyAccessState {
  status: string;
  expiresAt: string | null;
}

/**
 * true only when status === "active" AND expiresAt is in the future.
 * `now` is injectable for tests; defaults to the real current time.
 */
export function isCompanyAccessActive(company: CompanyAccessState, now: Date = new Date()): boolean {
  if (company.status !== "active") return false;
  if (!company.expiresAt) return false;
  return new Date(company.expiresAt).getTime() > now.getTime();
}
