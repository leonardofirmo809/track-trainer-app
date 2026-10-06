import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth-context";
import { listAdminUsers, updateUserRoles, confirmUserEmail } from "@/lib/admin-users.functions";
import { listCompanies } from "@/lib/admin-companies.functions";
import { listCoachStudents, transferCoachToCompany } from "@/lib/admin-coach-transfer.functions";
import {
  getUserCompanyContext,
  createCompanyAndLinkCoach,
  assignRunnerCompany,
  createCompanyForRunner,
} from "@/lib/admin-user-company.functions";
import { COMPANY_PLAN_VALUES, COMPANY_PLAN_LABEL, type CompanyPlan } from "@/lib/company-plan";
import { BILLING_CYCLE_VALUES, BILLING_CYCLE_LABEL, type BillingCycle } from "@/lib/company-validity";
import { isCompanyAccessActive } from "@/lib/company-access";
import { matchesCompanySearch } from "@/lib/company-search";
import { matchesCompanyFilter, USER_COMPANY_FILTER_VALUES, type UserCompanyFilter } from "@/lib/user-company-filter";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { toast } from "sonner";
import { Loader2, ShieldCheck, Search, Building2, Check, ChevronsUpDown, MailWarning } from "lucide-react";

export const Route = createFileRoute("/_authenticated/admin/usuarios")({ component: AdminUsuariosPage });

type AppRole = "admin" | "coach" | "runner";
type CompanyRole = "owner" | "admin" | "coach";

interface UserRow {
  id: string;
  email: string;
  full_name: string | null;
  roles: string[];
  created_at: string;
  companyId: string | null;
  companyName: string | null;
  hasCompany: boolean;
  emailConfirmed: boolean;
}

interface CompanyOption {
  id: string;
  name: string;
  status: string;
  plan: CompanyPlan;
  expires_at: string;
}

const COMPANY_FILTER_LABEL: Record<UserCompanyFilter, string> = {
  all: "Todos",
  with: "Com empresa",
  without: "Sem empresa",
};

interface UserCompanyContext {
  roles: string[];
  isAdmin: boolean;
  isCoach: boolean;
  isRunner: boolean;
  companyMembership: { companyId: string; role: CompanyRole; companyName: string | null } | null;
  runnerStudent: { studentId: string; fullName: string; companyId: string | null; companyName: string | null } | null;
}

interface CoachStudentRow {
  id: string;
  full_name: string;
  company_id: string | null;
}

const ALL_ROLES: AppRole[] = ["admin", "coach", "runner"];

const ROLE_LABEL: Record<AppRole, string> = {
  admin: "Admin",
  coach: "Coach",
  runner: "Runner",
};

const COMPANY_ROLE_LABEL: Record<CompanyRole, string> = {
  owner: "Proprietário",
  admin: "Admin",
  coach: "Coach",
};

async function errMsg(e: unknown): Promise<string> {
  if (e instanceof Response) return (await e.text()) || "Erro";
  return e instanceof Error ? e.message : "Erro inesperado";
}

function roleBadgeClass(role: AppRole, active: boolean): string {
  if (!active) return "opacity-25 border-dashed cursor-pointer hover:opacity-50 transition-opacity";
  const base = "cursor-pointer hover:opacity-75 transition-opacity ";
  if (role === "admin") return base + "bg-primary text-primary-foreground";
  if (role === "coach") return base + "bg-secondary text-secondary-foreground";
  return base + "bg-green-100 text-green-800 border-green-300 dark:bg-green-900 dark:text-green-200";
}

// ── CompanyPicker ────────────────────────────────────────────────────────────
//
// Combobox de busca por nome de empresa (Command/Popover, mesmo padrão do
// StudentPicker e do seletor de treinador em admin.empresas.tsx). Filtra
// localmente com matchesCompanySearch (mesma função pura já usada e testada
// na busca de empresas de admin.empresas.tsx) em vez do filtro fuzzy padrão
// do cmdk (shouldFilter=false), para garantir exatamente a normalização
// exigida (sem diferenciar maiúsculas/minúsculas, ignorando espaços
// extras). `companies` já deve vir filtrada para "elegível como destino"
// (status='active' E não vencida — isCompanyAccessActive) pelo chamador:
// uma empresa vencida pode continuar aparecendo em outras telas (Empresas,
// renovação), mas nunca aqui.

function CompanyPicker({
  companies,
  value,
  onChange,
}: {
  companies: CompanyOption[];
  value: string;
  onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const selected = companies.find((c) => c.id === value) ?? null;
  const filtered = companies.filter((c) => matchesCompanySearch({ name: c.name, memberEmails: [] }, query));

  return (
    <Popover
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        if (!v) setQuery("");
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="outline" role="combobox" aria-expanded={open} className="w-full justify-between font-normal">
          <span className="truncate">{selected ? selected.name : "Buscar empresa pelo nome…"}</span>
          <ChevronsUpDown className="size-4 opacity-60 shrink-0" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(92vw,420px)] p-0">
        <Command shouldFilter={false}>
          <CommandInput placeholder="Buscar empresa…" value={query} onValueChange={setQuery} />
          <CommandList>
            <CommandEmpty>Nenhuma empresa encontrada.</CommandEmpty>
            <CommandGroup>
              {filtered.map((c) => (
                <CommandItem
                  key={c.id}
                  value={c.id}
                  onSelect={() => {
                    onChange(c.id);
                    setOpen(false);
                  }}
                  className="cursor-pointer"
                >
                  <Check className={cn("mr-2 size-4", value === c.id ? "opacity-100" : "opacity-0")} />
                  <span className="truncate">{c.name}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
        {query && (
          <div className="border-t p-1.5">
            <Button variant="ghost" size="sm" className="w-full text-xs" onClick={() => setQuery("")}>
              Limpar busca
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

function AdminUsuariosPage() {
  const { user } = useAuth();
  const [users, setUsers] = useState<UserRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);
  const [pendingOp, setPendingOp] = useState<{ userId: string; role: AppRole } | null>(null);
  const [confirmingEmail, setConfirmingEmail] = useState<string | null>(null);

  // Busca por nome ou e-mail + filtro de vínculo empresarial
  const [userSearch, setUserSearch] = useState("");
  const [companyFilter, setCompanyFilter] = useState<UserCompanyFilter>("all");

  // Diálogo "Gerenciar empresa"
  const [manageTarget, setManageTarget] = useState<UserRow | null>(null);
  const [contextLoading, setContextLoading] = useState(false);
  const [userCompanyContext, setUserCompanyContext] = useState<UserCompanyContext | null>(null);
  const [activeCompanies, setActiveCompanies] = useState<CompanyOption[]>([]);
  const [companyMode, setCompanyMode] = useState<"existing" | "new" | "none">("existing");
  const [targetCompanyId, setTargetCompanyId] = useState("");
  const [companyRole, setCompanyRole] = useState<CompanyRole | "">("");
  const [newCompanyName, setNewCompanyName] = useState("");
  const [newCompanyPlan, setNewCompanyPlan] = useState<CompanyPlan | "">("");
  const [newCompanyBillingCycle, setNewCompanyBillingCycle] = useState<BillingCycle | "">("");
  const [coachStudents, setCoachStudents] = useState<CoachStudentRow[]>([]);
  const [coachStudentsLoading, setCoachStudentsLoading] = useState(false);
  const [selectedStudentIds, setSelectedStudentIds] = useState<Set<string>>(new Set());
  const [submittingCompany, setSubmittingCompany] = useState(false);

  const listFn = useServerFn(listAdminUsers);
  const updateFn = useServerFn(updateUserRoles);
  const confirmEmailFn = useServerFn(confirmUserEmail);
  const listCompaniesFn = useServerFn(listCompanies);
  const getUserCompanyContextFn = useServerFn(getUserCompanyContext);
  const listCoachStudentsFn = useServerFn(listCoachStudents);
  const transferCoachFn = useServerFn(transferCoachToCompany);
  const createCompanyForCoachFn = useServerFn(createCompanyAndLinkCoach);
  const assignRunnerCompanyFn = useServerFn(assignRunnerCompany);
  const createCompanyForRunnerFn = useServerFn(createCompanyForRunner);

  const load = async () => {
    setLoading(true);
    try {
      const data = await listFn();
      setUsers((data ?? []) as UserRow[]);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Erro ao carregar usuários");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  // ── Busca (nome ou e-mail, sem diferenciar maiúsculas/minúsculas, ignora
  //     espaços extras) + filtro de vínculo empresarial (matchesCompanyFilter,
  //     pura e testada) — tudo já carregado por listAdminUsers, filtro local,
  //     os dois combinam livremente. ──────────────────────────────────────
  const normalizeSearch = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  const userSearchQuery = normalizeSearch(userSearch);
  const filteredUsers = users.filter((u) => {
    if (!matchesCompanyFilter(u, companyFilter)) return false;
    if (!userSearchQuery) return true;
    const name = normalizeSearch(u.full_name ?? "");
    const email = normalizeSearch(u.email ?? "");
    return name.includes(userSearchQuery) || email.includes(userSearchQuery);
  });

  function emptyUsersMessage(): string {
    if (userSearchQuery) return `Nenhum nome ou e-mail corresponde a "${userSearch.trim()}".`;
    if (companyFilter === "without") return "Nenhum usuário sem empresa encontrado.";
    if (companyFilter === "with") return "Nenhum usuário com empresa encontrado.";
    return "Nenhum usuário encontrado.";
  }

  // ── Gerenciar empresa ──────────────────────────────────────────────────────

  const openManageCompany = async (target: UserRow) => {
    setManageTarget(target);
    setUserCompanyContext(null);
    setActiveCompanies([]);
    setCompanyMode("existing");
    setTargetCompanyId("");
    setCompanyRole("");
    setNewCompanyName(target.full_name ?? "");
    setNewCompanyPlan("");
    setNewCompanyBillingCycle("");
    setCoachStudents([]);
    setSelectedStudentIds(new Set());
    setContextLoading(true);
    try {
      const [ctx, companiesData] = await Promise.all([
        getUserCompanyContextFn({ data: { userId: target.id } }),
        listCompaniesFn(),
      ]);
      const userCtx = ctx as UserCompanyContext;
      setUserCompanyContext(userCtx);
      setActiveCompanies(
        ((companiesData ?? []) as CompanyOption[]).filter((c) =>
          isCompanyAccessActive({ status: c.status, expiresAt: c.expires_at }),
        ),
      );

      if (userCtx.isCoach) {
        setCoachStudentsLoading(true);
        try {
          const rows = await listCoachStudentsFn({ data: { coachUserId: target.id } });
          const list = (rows ?? []) as CoachStudentRow[];
          setCoachStudents(list);
          setSelectedStudentIds(new Set(list.map((s) => s.id)));
        } finally {
          setCoachStudentsLoading(false);
        }
      } else if (userCtx.isRunner && !userCtx.runnerStudent) {
        // Corredor sem onboarding concluído: nada a vincular ainda.
        setCompanyMode("none");
      }
    } catch (e) {
      toast.error(await errMsg(e));
      setManageTarget(null);
    } finally {
      setContextLoading(false);
    }
  };

  const closeManageCompany = () => {
    if (submittingCompany) return;
    setManageTarget(null);
  };

  const toggleStudentForManage = (id: string) => {
    setSelectedStudentIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // Atualiza a linha do usuário na listagem localmente (id/nome da empresa e
  // hasCompany) — sem refazer listAdminUsers, sem reload de página. Isso é o
  // que faz o usuário sumir de "Sem empresa" (ou aparecer em "Com empresa")
  // imediatamente após o vínculo/transferência.
  const patchUserCompany = (userId: string, companyId: string | null, companyName: string | null) => {
    setUsers((prev) =>
      prev.map((u) => (u.id === userId ? { ...u, companyId, companyName, hasCompany: companyId !== null } : u)),
    );
  };

  const submitManageCompany = async () => {
    if (!manageTarget || !userCompanyContext) return;
    const isCoachFlow = userCompanyContext.isCoach;

    if (companyMode === "existing" && !targetCompanyId) {
      return toast.error("Selecione uma empresa.");
    }
    if (companyMode === "new" && !newCompanyName.trim()) {
      return toast.error("Informe o nome da nova empresa.");
    }
    if (companyMode === "new" && !newCompanyPlan) {
      return toast.error("Selecione o plano da nova empresa.");
    }
    if (companyMode === "new" && !newCompanyBillingCycle) {
      return toast.error("Selecione a validade da nova empresa.");
    }
    if (isCoachFlow && companyMode === "existing" && !companyRole) {
      return toast.error("Selecione o papel do treinador na empresa.");
    }

    setSubmittingCompany(true);
    try {
      if (isCoachFlow) {
        if (companyMode === "existing") {
          await transferCoachFn({
            data: {
              coachUserId: manageTarget.id,
              targetCompanyId,
              role: companyRole as CompanyRole,
              studentIds: Array.from(selectedStudentIds),
            },
          });
          const companyName = activeCompanies.find((c) => c.id === targetCompanyId)?.name ?? null;
          patchUserCompany(manageTarget.id, targetCompanyId, companyName);
        } else {
          const result = await createCompanyForCoachFn({
            data: {
              coachUserId: manageTarget.id,
              companyName: newCompanyName.trim(),
              plan: newCompanyPlan as CompanyPlan,
              billingCycle: newCompanyBillingCycle as BillingCycle,
              studentIds: Array.from(selectedStudentIds),
            },
          });
          patchUserCompany(manageTarget.id, result?.company_id ?? null, result?.company_name ?? null);
        }
        toast.success("Empresa do treinador atualizada com sucesso.");
      } else {
        if (companyMode === "existing") {
          await assignRunnerCompanyFn({ data: { runnerUserId: manageTarget.id, targetCompanyId } });
          const companyName = activeCompanies.find((c) => c.id === targetCompanyId)?.name ?? null;
          patchUserCompany(manageTarget.id, targetCompanyId, companyName);
          toast.success("Corredor vinculado à empresa.");
        } else if (companyMode === "none") {
          await assignRunnerCompanyFn({ data: { runnerUserId: manageTarget.id, targetCompanyId: null } });
          patchUserCompany(manageTarget.id, null, null);
          toast.success("Vínculo empresarial do corredor removido.");
        } else {
          const result = await createCompanyForRunnerFn({
            data: {
              runnerUserId: manageTarget.id,
              companyName: newCompanyName.trim(),
              plan: newCompanyPlan as CompanyPlan,
              billingCycle: newCompanyBillingCycle as BillingCycle,
            },
          });
          patchUserCompany(manageTarget.id, result?.company_id ?? null, result?.company_name ?? null);
          toast.success("Empresa criada e corredor vinculado.");
        }
      }
      setManageTarget(null);
    } catch (e) {
      toast.error(await errMsg(e));
    } finally {
      setSubmittingCompany(false);
    }
  };

  const applyUpdate = async (targetUserId: string, role: AppRole, action: "add" | "remove") => {
    setSaving(targetUserId);
    try {
      await updateFn({ data: { targetUserId, role, action } });
      toast.success(action === "add" ? `Role ${ROLE_LABEL[role]} adicionada.` : `Role ${ROLE_LABEL[role]} removida.`);
      await load();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      toast.error(msg || "Erro ao atualizar permissão");
    } finally {
      setSaving(null);
      setPendingOp(null);
    }
  };

  const toggle = (targetUserId: string, role: AppRole, hasRole: boolean) => {
    if (saving) return;
    if (!hasRole) {
      applyUpdate(targetUserId, role, "add");
    } else if (role === "admin") {
      setPendingOp({ userId: targetUserId, role });
    } else {
      applyUpdate(targetUserId, role, "remove");
    }
  };

  const handleConfirmEmail = async (targetUserId: string) => {
    setConfirmingEmail(targetUserId);
    try {
      const result = await confirmEmailFn({ data: { targetUserId } });
      toast.success(
        result?.alreadyConfirmed
          ? "Este e-mail já estava confirmado."
          : "E-mail confirmado. O usuário já pode fazer login normalmente.",
      );
      setUsers((prev) => prev.map((u) => (u.id === targetUserId ? { ...u, emailConfirmed: true } : u)));
    } catch (e) {
      toast.error(await errMsg(e));
    } finally {
      setConfirmingEmail(null);
    }
  };

  return (
    <TooltipProvider>
      <div className="space-y-6 max-w-6xl">
        <div>
          <h1 className="text-3xl font-display font-bold">Usuários e Permissões</h1>
          <p className="text-muted-foreground">Gerencie roles de todos os usuários do sistema.</p>
        </div>

        {!loading && users.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative max-w-md flex-1 min-w-[220px]">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
              <Input
                placeholder="Buscar por nome ou e-mail…"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                className="pl-9"
              />
            </div>
            <Select value={companyFilter} onValueChange={(v) => setCompanyFilter(v as UserCompanyFilter)}>
              <SelectTrigger className="w-[170px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                {USER_COMPANY_FILTER_VALUES.map((f) => (
                  <SelectItem key={f} value={f}>{COMPANY_FILTER_LABEL[f]}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <ShieldCheck className="size-5" />
              Usuários cadastrados
            </CardTitle>
            <CardDescription>
              Clique em uma role para adicioná-la (opaca = inativa) ou removê-la. A remoção de Admin exige
              confirmação.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {loading ? (
              <div className="flex items-center gap-2 py-6 text-muted-foreground">
                <Loader2 className="size-4 animate-spin" />
                Carregando…
              </div>
            ) : users.length === 0 ? (
              <p className="py-6 text-muted-foreground">Nenhum usuário encontrado.</p>
            ) : filteredUsers.length === 0 ? (
              <div className="py-10 text-center">
                <Search className="size-8 mx-auto text-muted-foreground mb-2" />
                <p className="font-semibold">Nenhum usuário encontrado</p>
                <p className="text-sm text-muted-foreground mt-1">{emptyUsersMessage()}</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <Table className="min-w-[640px]">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Nome</TableHead>
                      <TableHead>Email</TableHead>
                      <TableHead>ID</TableHead>
                      <TableHead>Roles</TableHead>
                      <TableHead>Empresa</TableHead>
                      <TableHead>Criado em</TableHead>
                      <TableHead className="text-right">Ações</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredUsers.map((u) => {
                      const isSelf = u.id === user?.id;
                      const isBusy = saving === u.id;
                      const canManageCompany = !u.roles.includes("admin") && (u.roles.includes("coach") || u.roles.includes("runner"));
                      return (
                        <TableRow key={u.id}>
                          <TableCell className="font-medium whitespace-nowrap">
                            {u.full_name ?? "—"}
                            {isSelf && (
                              <span className="ml-2 text-xs text-muted-foreground">(você)</span>
                            )}
                          </TableCell>
                          <TableCell className="text-sm">
                            <div className="flex items-center gap-1.5">
                              <span>{u.email}</span>
                              {!u.emailConfirmed && (
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <button
                                      type="button"
                                      disabled={confirmingEmail === u.id}
                                      onClick={() => void handleConfirmEmail(u.id)}
                                      className="text-amber-600 dark:text-amber-400 disabled:opacity-50"
                                      aria-label="Confirmar e-mail manualmente"
                                    >
                                      {confirmingEmail === u.id ? (
                                        <Loader2 className="size-3.5 animate-spin" />
                                      ) : (
                                        <MailWarning className="size-3.5" />
                                      )}
                                    </button>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    E-mail não confirmado — o usuário não consegue entrar. Clique para confirmar
                                    manualmente (mesmo efeito de clicar no link enviado pelo Supabase).
                                  </TooltipContent>
                                </Tooltip>
                              )}
                            </div>
                          </TableCell>
                          <TableCell>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <span className="font-mono text-xs text-muted-foreground cursor-default">
                                  {u.id.slice(0, 8)}…
                                </span>
                              </TooltipTrigger>
                              <TooltipContent>
                                <p className="font-mono text-xs select-all">{u.id}</p>
                              </TooltipContent>
                            </Tooltip>
                          </TableCell>
                          <TableCell>
                            <div className="flex flex-wrap gap-1.5">
                              {isBusy && <Loader2 className="size-4 animate-spin self-center text-muted-foreground" />}
                              {ALL_ROLES.map((role) => {
                                const hasRole = u.roles.includes(role);
                                const isOwnAdmin = isSelf && role === "admin";
                                return (
                                  <Tooltip key={role}>
                                    <TooltipTrigger asChild>
                                      <button
                                        disabled={isBusy || isOwnAdmin}
                                        onClick={() => toggle(u.id, role, hasRole)}
                                        className="focus:outline-none disabled:pointer-events-none"
                                        aria-label={`${hasRole ? "Remover" : "Adicionar"} role ${ROLE_LABEL[role]}`}
                                      >
                                        <Badge
                                          variant="outline"
                                          className={roleBadgeClass(role, hasRole)}
                                        >
                                          {ROLE_LABEL[role]}
                                        </Badge>
                                      </button>
                                    </TooltipTrigger>
                                    {isOwnAdmin && (
                                      <TooltipContent>
                                        Você não pode remover seu próprio acesso de administrador
                                      </TooltipContent>
                                    )}
                                  </Tooltip>
                                );
                              })}
                            </div>
                          </TableCell>
                          <TableCell className="text-sm whitespace-nowrap">
                            {u.companyName ?? <span className="text-muted-foreground">—</span>}
                          </TableCell>
                          <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
                            {new Date(u.created_at).toLocaleDateString("pt-BR")}
                          </TableCell>
                          <TableCell className="text-right">
                            {canManageCompany && (
                              <Button size="sm" variant="outline" onClick={() => void openManageCompany(u)}>
                                <Building2 className="size-3.5 mr-1" /> Gerenciar empresa
                              </Button>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>

        <AlertDialog open={!!pendingOp} onOpenChange={(open) => !open && setPendingOp(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Remover acesso de administrador</AlertDialogTitle>
              <AlertDialogDescription>
                Tem certeza que deseja remover a role <strong>Admin</strong> deste usuário? Ele perderá acesso a
                todas as funções administrativas imediatamente.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel onClick={() => setPendingOp(null)}>Cancelar</AlertDialogCancel>
              <AlertDialogAction
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                onClick={() => pendingOp && applyUpdate(pendingOp.userId, pendingOp.role, "remove")}
              >
                Remover
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        {/* ── Gerenciar empresa ──────────────────────────────────────────────── */}
        <Dialog open={!!manageTarget} onOpenChange={(v) => !v && closeManageCompany()}>
          <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Gerenciar empresa</DialogTitle>
              <DialogDescription>
                {manageTarget?.full_name ?? "—"} · {manageTarget?.email}
              </DialogDescription>
            </DialogHeader>

            {contextLoading ? (
              <div className="flex items-center gap-2 py-8 text-muted-foreground">
                <Loader2 className="size-4 animate-spin" /> Carregando…
              </div>
            ) : userCompanyContext ? (
              <div className="space-y-4">
                <div className="flex flex-wrap gap-1.5">
                  {userCompanyContext.roles.map((r) => (
                    <Badge key={r} variant="outline" className="text-xs">
                      {ROLE_LABEL[r as AppRole] ?? r}
                    </Badge>
                  ))}
                </div>

                <div className="rounded-md border p-3 text-sm">
                  <p className="text-muted-foreground text-xs uppercase tracking-wide mb-0.5">Empresa atual</p>
                  <p className="font-medium">
                    {userCompanyContext.isCoach
                      ? (userCompanyContext.companyMembership
                          ? `${userCompanyContext.companyMembership.companyName ?? "—"} (${COMPANY_ROLE_LABEL[userCompanyContext.companyMembership.role]})`
                          : "Nenhuma")
                      : (userCompanyContext.runnerStudent?.companyName ?? "Nenhuma")}
                  </p>
                </div>

                {userCompanyContext.isCoach ? (
                  <>
                    <RadioGroup value={companyMode} onValueChange={(v) => setCompanyMode(v as "existing" | "new")} className="space-y-2">
                      <label className="flex items-center gap-2 cursor-pointer">
                        <RadioGroupItem value="existing" /> Vincular a empresa existente
                      </label>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <RadioGroupItem value="new" /> Criar nova empresa
                      </label>
                    </RadioGroup>

                    {companyMode === "existing" ? (
                      <div className="space-y-1.5">
                        <Label>Empresa de destino</Label>
                        <CompanyPicker companies={activeCompanies} value={targetCompanyId} onChange={setTargetCompanyId} />
                      </div>
                    ) : (
                      <div className="space-y-3">
                        <div className="space-y-1.5">
                          <Label>Nome da nova empresa</Label>
                          <Input value={newCompanyName} onChange={(e) => setNewCompanyName(e.target.value)} maxLength={150} />
                        </div>
                        <div className="space-y-1.5">
                          <Label>Plano</Label>
                          <Select value={newCompanyPlan} onValueChange={(v) => setNewCompanyPlan(v as CompanyPlan)}>
                            <SelectTrigger><SelectValue placeholder="Selecione o plano…" /></SelectTrigger>
                            <SelectContent>
                              {COMPANY_PLAN_VALUES.map((p) => (
                                <SelectItem key={p} value={p}>{COMPANY_PLAN_LABEL[p]}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="space-y-1.5">
                          <Label>Validade</Label>
                          <Select value={newCompanyBillingCycle} onValueChange={(v) => setNewCompanyBillingCycle(v as BillingCycle)}>
                            <SelectTrigger><SelectValue placeholder="Selecione a validade…" /></SelectTrigger>
                            <SelectContent>
                              {BILLING_CYCLE_VALUES.map((c) => (
                                <SelectItem key={c} value={c}>{BILLING_CYCLE_LABEL[c]}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      </div>
                    )}

                    {companyMode === "existing" ? (
                      <div className="space-y-1.5">
                        <Label>Papel na empresa</Label>
                        <Select value={companyRole} onValueChange={(v) => setCompanyRole(v as CompanyRole)}>
                          <SelectTrigger><SelectValue placeholder="Selecione o papel…" /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="owner">{COMPANY_ROLE_LABEL.owner}</SelectItem>
                            <SelectItem value="admin">{COMPANY_ROLE_LABEL.admin}</SelectItem>
                            <SelectItem value="coach">{COMPANY_ROLE_LABEL.coach}</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    ) : (
                      <p className="text-xs text-muted-foreground">
                        Ao criar uma nova empresa, o treinador entra automaticamente como owner (com todas as permissões).
                      </p>
                    )}

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <Label>Alunos a transferir junto</Label>
                        <span className="text-xs text-muted-foreground">
                          {selectedStudentIds.size} de {coachStudents.length} selecionado(s)
                        </span>
                      </div>
                      {coachStudentsLoading ? (
                        <div className="flex items-center gap-2 py-3 text-sm text-muted-foreground">
                          <Loader2 className="size-4 animate-spin" /> Carregando alunos…
                        </div>
                      ) : coachStudents.length === 0 ? (
                        <p className="text-sm text-muted-foreground py-2">Este treinador não tem alunos vinculados.</p>
                      ) : (
                        <div className="max-h-40 overflow-y-auto rounded-md border divide-y">
                          {coachStudents.map((s) => (
                            <label key={s.id} className="flex items-center gap-2 px-3 py-2 text-sm cursor-pointer hover:bg-muted/40">
                              <Checkbox checked={selectedStudentIds.has(s.id)} onCheckedChange={() => toggleStudentForManage(s.id)} />
                              <span className="truncate">{s.full_name}</span>
                            </label>
                          ))}
                        </div>
                      )}
                      <p className="text-xs text-muted-foreground">
                        Alunos não selecionados permanecerão na empresa atual do treinador, sem nenhuma alteração.
                      </p>
                    </div>
                  </>
                ) : (
                  <>
                    <RadioGroup value={companyMode} onValueChange={(v) => setCompanyMode(v as "existing" | "new" | "none")} className="space-y-2">
                      <label className="flex items-center gap-2 cursor-pointer">
                        <RadioGroupItem value="existing" /> Vincular a empresa existente
                      </label>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <RadioGroupItem value="new" /> Criar nova empresa
                      </label>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <RadioGroupItem value="none" /> Sem empresa (remover vínculo)
                      </label>
                    </RadioGroup>

                    {!userCompanyContext.runnerStudent && (
                      <p className="text-sm text-destructive">
                        Este corredor ainda não concluiu o cadastro de aluno (onboarding) — nenhuma ação de empresa pode ser aplicada ainda.
                      </p>
                    )}

                    {companyMode === "existing" && (
                      <div className="space-y-1.5">
                        <Label>Empresa de destino</Label>
                        <CompanyPicker companies={activeCompanies} value={targetCompanyId} onChange={setTargetCompanyId} />
                      </div>
                    )}
                    {companyMode === "new" && (
                      <div className="space-y-3">
                        <div className="space-y-1.5">
                          <Label>Nome da nova empresa</Label>
                          <Input value={newCompanyName} onChange={(e) => setNewCompanyName(e.target.value)} maxLength={150} />
                        </div>
                        <div className="space-y-1.5">
                          <Label>Plano</Label>
                          <Select value={newCompanyPlan} onValueChange={(v) => setNewCompanyPlan(v as CompanyPlan)}>
                            <SelectTrigger><SelectValue placeholder="Selecione o plano…" /></SelectTrigger>
                            <SelectContent>
                              {COMPANY_PLAN_VALUES.map((p) => (
                                <SelectItem key={p} value={p}>{COMPANY_PLAN_LABEL[p]}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="space-y-1.5">
                          <Label>Validade</Label>
                          <Select value={newCompanyBillingCycle} onValueChange={(v) => setNewCompanyBillingCycle(v as BillingCycle)}>
                            <SelectTrigger><SelectValue placeholder="Selecione a validade…" /></SelectTrigger>
                            <SelectContent>
                              {BILLING_CYCLE_VALUES.map((c) => (
                                <SelectItem key={c} value={c}>{BILLING_CYCLE_LABEL[c]}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      </div>
                    )}
                    {companyMode === "none" && (
                      <p className="text-xs text-muted-foreground">
                        O corredor fica sem nenhuma empresa. Seu cadastro, testes, planilhas e histórico permanecem intactos.
                      </p>
                    )}
                  </>
                )}
              </div>
            ) : null}

            <DialogFooter>
              <Button variant="outline" onClick={closeManageCompany} disabled={submittingCompany}>
                Cancelar
              </Button>
              <Button
                onClick={() => void submitManageCompany()}
                disabled={
                  submittingCompany ||
                  contextLoading ||
                  !userCompanyContext ||
                  (userCompanyContext?.isRunner && !userCompanyContext.isCoach && !userCompanyContext.runnerStudent)
                }
              >
                {submittingCompany ? "Salvando…" : "Confirmar"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </TooltipProvider>
  );
}
