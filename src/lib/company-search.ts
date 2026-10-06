// Pure, dependency-free by design — imported by admin.empresas.tsx and by
// its unit test (which can't resolve the "@/" alias or touch Supabase
// without a bundler). Mirrors the shape of customize-training-decision.ts.

export function normalizeCompanySearch(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Matches a company by name OR by any linked member's e-mail — case- and
 * whitespace-insensitive. An empty/whitespace-only query matches everything
 * (no filtering applied).
 */
export function matchesCompanySearch(
  company: { name: string; memberEmails: string[] },
  query: string,
): boolean {
  const q = normalizeCompanySearch(query);
  if (!q) return true;
  if (normalizeCompanySearch(company.name).includes(q)) return true;
  return company.memberEmails.some((email) => normalizeCompanySearch(email).includes(q));
}
