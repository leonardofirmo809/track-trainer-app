// Pure, dependency-free by design — imported by admin.usuarios.tsx and by
// its unit test (which can't resolve the "@/" alias or touch Supabase
// without a bundler). Mirrors the shape of company-search.ts.

export const USER_COMPANY_FILTER_VALUES = ["all", "with", "without"] as const;
export type UserCompanyFilter = (typeof USER_COMPANY_FILTER_VALUES)[number];

export interface UserForCompanyFilter {
  roles: string[];
  hasCompany: boolean;
}

/**
 * "Sem empresa" nunca inclui administrador global — ele está fora do fluxo
 * de gerenciamento empresarial e não precisa de vínculo. Isso vale mesmo
 * que o admin também tenha papel coach/runner sem empresa de fato: ele
 * simplesmente nunca aparece nesse balde específico (ainda aparece em
 * "Todos", e em "Com empresa" se de fato tiver uma).
 */
export function matchesCompanyFilter(user: UserForCompanyFilter, filter: UserCompanyFilter): boolean {
  if (filter === "all") return true;
  if (filter === "without") {
    if (user.roles.includes("admin")) return false;
    return !user.hasCompany;
  }
  return user.hasCompany;
}
