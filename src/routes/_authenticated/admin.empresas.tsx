import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import {
  listCompanies,
  createCompany,
  updateCompany,
  updateCompanyPlan,
  listCompanyPlanHistory,
  listCompanyValidityHistory,
  renewCompanyAccess,
  listCompanyMembers,
  addCompanyMember,
  removeCompanyMember,
  updateCompanyMemberRole,
  updateCompanyMemberPermissions,
} from "@/lib/admin-companies.functions";
import {
  COMPANY_PLAN_VALUES,
  COMPANY_PLAN_LABEL,
  decidePlanChange,
  type CompanyPlan,
} from "@/lib/company-plan";
import {
  BILLING_CYCLE_VALUES,
  BILLING_CYCLE_LABEL,
  previewRenewal,
  type BillingCycle,
} from "@/lib/company-validity";
import { isCompanyAccessActive } from "@/lib/company-access";
import {
  listCompanyStudents,
  listStudentsWithoutCompany,
  addStudentToCompany,
  removeStudentFromCompany,
} from "@/lib/admin-company-students.functions";
import { listAdminUsers } from "@/lib/admin-users.functions";
import {
  listTransferableCoaches,
  listCoachStudents,
  transferCoachToCompany,
} from "@/lib/admin-coach-transfer.functions";
import { matchesCompanySearch } from "@/lib/company-search";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  Building2, Loader2, Pencil, Plus, Trash2, UserPlus, Users, GraduationCap,
  History, TrendingUp, TrendingDown, Search, ArrowRightLeft, Check, ChevronsUpDown,
  RefreshCw, CalendarClock,
} from "lucide-react";

export const Route = createFileRoute("/_authenticated/admin/empresas")({
  component: AdminEmpresasPage,
});

type CompanyRole = "owner" | "admin" | "coach";
type CompanyStatus = "active" | "inactive";

interface Company {
  id: string;
  name: string;
  slug: string | null;
  status: string;
  plan: CompanyPlan;
  billing_cycle: BillingCycle;
  expires_at: string;
  created_at: string;
  memberEmails: string[];
}

interface TransferableCoach {
  userId: string;
  fullName: string | null;
  email: string;
  currentCompanyId: string | null;
  currentCompanyName: string | null;
  currentCompanyRole: CompanyRole | null;
}

interface CoachStudent {
  id: string;
  full_name: string;
  company_id: string | null;
}

interface PlanHistoryEntry {
  id: string;
  previous_plan: CompanyPlan | null;
  new_plan: CompanyPlan;
  changed_by: string | null;
  changed_by_email: string | null;
  changed_by_name: string | null;
  reason: string | null;
  origin: "company_creation" | "manual";
  created_at: string;
}

interface ValidityHistoryEntry {
  id: string;
  previous_expires_at: string | null;
  new_expires_at: string;
  billing_cycle: BillingCycle;
  changed_by: string | null;
  changed_by_email: string | null;
  changed_by_name: string | null;
  reason: string | null;
  origin: "company_creation" | "manual_renewal" | "existing_company_backfill";
  created_at: string;
}

interface Member {
  id: string;
  user_id: string;
  role: CompanyRole;
  can_manage_students: boolean;
  can_manage_training: boolean;
  created_at: string;
  email: string;
  full_name: string | null;
}

interface UserRow {
  id: string;
  email: string;
  full_name: string | null;
}

interface CompanyStudent {
  id: string;
  full_name: string;
  email: string | null;
  phone: string | null;
  coach_id: string | null;
  coach_name: string | null;
  created_at: string;
}

interface UnassignedStudent {
  id: string;
  full_name: string;
  email: string | null;
  phone: string | null;
}

const ROLE_LABEL: Record<CompanyRole, string> = {
  owner: "Proprietário",
  admin: "Admin",
  coach: "Coach",
};

function statusBadge(status: string) {
  return status === "active" ? <Badge>Ativa</Badge> : <Badge variant="outline">Inativa</Badge>;
}

// Distinto do statusBadge acima (que reflete companies.status, o toggle
// manual ativa/inativa): este reflete a REGRA DE ACESSO completa — status
// ativo E dentro da validade — mesma função isCompanyAccessActive usada no
// gate server-side (company-permissions.server.ts). Puramente de exibição:
// o bloqueio real nunca depende deste componente.
function accessBadge(company: Pick<Company, "status" | "expires_at">) {
  const active = isCompanyAccessActive({ status: company.status, expiresAt: company.expires_at });
  return active ? (
    <Badge className="bg-emerald-600 hover:bg-emerald-600 text-white">Ativo</Badge>
  ) : (
    <Badge variant="destructive">Vencido</Badge>
  );
}

function planBadge(plan: CompanyPlan) {
  return plan === "completo" ? (
    <Badge className="bg-emerald-600 hover:bg-emerald-600 text-white">
      {COMPANY_PLAN_LABEL.completo}
    </Badge>
  ) : (
    <Badge variant="secondary">{COMPANY_PLAN_LABEL.basico}</Badge>
  );
}

const ORIGIN_LABEL: Record<PlanHistoryEntry["origin"], string> = {
  company_creation: "Criação da empresa",
  manual: "Alteração manual",
};

const VALIDITY_ORIGIN_LABEL: Record<ValidityHistoryEntry["origin"], string> = {
  company_creation: "Criação da empresa",
  manual_renewal: "Renovação manual",
  existing_company_backfill: "Backfill (empresa existente antes da funcionalidade)",
};

function formatDateTime(iso: string) {
  return new Date(iso).toLocaleString("pt-BR");
}

const EXPIRED_DESTINATION_TOOLTIP =
  "Empresa vencida ou inativa não pode receber novos vínculos. Renove o acesso primeiro.";

async function errMsg(e: unknown) {
  if (e instanceof Response) return (await e.text()) || "Erro";
  return e instanceof Error ? e.message : "Erro inesperado";
}

function AdminEmpresasPage() {
  const [companies, setCompanies] = useState<Company[]>([]);
  const [loading, setLoading] = useState(true);

  // Sheet: company detail
  const [sheetCompany, setSheetCompany] = useState<Company | null>(null);
  const [activeTab, setActiveTab] = useState<"membros" | "alunos" | "plano" | "validade">("membros");

  // Plan history state
  const [planHistory, setPlanHistory] = useState<PlanHistoryEntry[]>([]);
  const [planHistoryLoading, setPlanHistoryLoading] = useState(false);

  // Validity history state
  const [validityHistory, setValidityHistory] = useState<ValidityHistoryEntry[]>([]);
  const [validityHistoryLoading, setValidityHistoryLoading] = useState(false);

  // Change plan dialog
  const [planChangeTarget, setPlanChangeTarget] = useState<Company | null>(null);
  const [pcReason, setPcReason] = useState("");
  const [changingPlan, setChangingPlan] = useState(false);

  // Renew access dialog
  const [renewTarget, setRenewTarget] = useState<Company | null>(null);
  // Sem valor inicial de propósito (mesmo raciocínio de cPlan/cBillingCycle
  // abaixo): a confirmação fica desabilitada até o admin escolher o ciclo.
  const [renewCycle, setRenewCycle] = useState<BillingCycle | "">("");
  const [renewReason, setRenewReason] = useState("");
  const [renewing, setRenewing] = useState(false);

  // Members state
  const [members, setMembers] = useState<Member[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [allUsers, setAllUsers] = useState<UserRow[]>([]);

  // Students state
  const [companyStudents, setCompanyStudents] = useState<CompanyStudent[]>([]);
  const [studentsLoading, setStudentsLoading] = useState(false);
  const [unassignedStudents, setUnassignedStudents] = useState<UnassignedStudent[]>([]);
  const [unassignedLoading, setUnassignedLoading] = useState(false);

  // Create company dialog
  const [createOpen, setCreateOpen] = useState(false);
  const [cName, setCName] = useState("");
  const [cSlug, setCSlug] = useState("");
  // No default on purpose: "" is not a valid plan, so the create button stays
  // disabled and submitCreate refuses to send until the admin explicitly
  // picks one — there is no silent default plan.
  const [cPlan, setCPlan] = useState<CompanyPlan | "">("");
  const [cBillingCycle, setCBillingCycle] = useState<BillingCycle | "">("");
  const [creating, setCreating] = useState(false);

  // Edit company dialog
  const [editTarget, setEditTarget] = useState<Company | null>(null);
  const [eName, setEName] = useState("");
  const [eSlug, setESlug] = useState("");
  const [eStatus, setEStatus] = useState<CompanyStatus>("active");
  const [editing, setEditing] = useState(false);

  // Add member dialog
  const [addMemberOpen, setAddMemberOpen] = useState(false);
  const [amUserId, setAmUserId] = useState("");
  const [amRole, setAmRole] = useState<CompanyRole>("coach");
  const [addingMember, setAddingMember] = useState(false);

  // Remove member confirmation
  const [removeTarget, setRemoveTarget] = useState<Member | null>(null);
  const [removingMember, setRemovingMember] = useState(false);

  // Role change in-progress
  const [roleChanging, setRoleChanging] = useState<string | null>(null);

  // Permission change in-progress (tracks userId)
  const [permChanging, setPermChanging] = useState<string | null>(null);

  // Add student dialog
  const [addStudentOpen, setAddStudentOpen] = useState(false);
  const [studentToAdd, setStudentToAdd] = useState("");
  const [addingStudent, setAddingStudent] = useState(false);

  // Remove student confirmation
  const [removeStudentTarget, setRemoveStudentTarget] = useState<CompanyStudent | null>(null);
  const [removingStudent, setRemovingStudent] = useState(false);

  // Company search (client-side — listCompanies already loads every company,
  // no pagination exists on this screen)
  const [companySearch, setCompanySearch] = useState("");

  // Transfer/link coach dialog
  const [transferOpen, setTransferOpen] = useState(false);
  const [transferCoaches, setTransferCoaches] = useState<TransferableCoach[]>([]);
  const [transferCoachesLoading, setTransferCoachesLoading] = useState(false);
  const [coachPickerOpen, setCoachPickerOpen] = useState(false);
  const [selectedCoach, setSelectedCoach] = useState<TransferableCoach | null>(null);
  const [transferRole, setTransferRole] = useState<CompanyRole | "">("");
  const [coachStudents, setCoachStudents] = useState<CoachStudent[]>([]);
  const [coachStudentsLoading, setCoachStudentsLoading] = useState(false);
  const [selectedStudentIds, setSelectedStudentIds] = useState<Set<string>>(new Set());
  const [transferring, setTransferring] = useState(false);

  // Server functions
  const listFn = useServerFn(listCompanies);
  const createFn = useServerFn(createCompany);
  const updateFn = useServerFn(updateCompany);
  const updatePlanFn = useServerFn(updateCompanyPlan);
  const listPlanHistoryFn = useServerFn(listCompanyPlanHistory);
  const listValidityHistoryFn = useServerFn(listCompanyValidityHistory);
  const renewFn = useServerFn(renewCompanyAccess);
  const listMembersFn = useServerFn(listCompanyMembers);
  const addMemberFn = useServerFn(addCompanyMember);
  const removeMemberFn = useServerFn(removeCompanyMember);
  const updateRoleFn = useServerFn(updateCompanyMemberRole);
  const listUsersFn = useServerFn(listAdminUsers);
  const updatePermsFn = useServerFn(updateCompanyMemberPermissions);
  const listStudentsFn = useServerFn(listCompanyStudents);
  const listUnassignedFn = useServerFn(listStudentsWithoutCompany);
  const addStudentFn = useServerFn(addStudentToCompany);
  const listTransferableCoachesFn = useServerFn(listTransferableCoaches);
  const listCoachStudentsFn = useServerFn(listCoachStudents);
  const transferCoachFn = useServerFn(transferCoachToCompany);
  const removeStudentFn = useServerFn(removeStudentFromCompany);

  // ── Load page data ─────────────────────────────────────────────────────────

  const load = async () => {
    setLoading(true);
    try {
      const [companiesData, usersData] = await Promise.all([listFn(), listUsersFn()]);
      setCompanies((companiesData ?? []) as Company[]);
      setAllUsers(((usersData ?? []) as UserRow[]).sort((a, b) =>
        (a.email ?? "").localeCompare(b.email ?? ""),
      ));
    } catch (e) {
      toast.error(await errMsg(e));
    } finally {
      setLoading(false);
    }
  };

  const loadMembers = async (companyId: string) => {
    setMembersLoading(true);
    setMembers([]);
    try {
      const data = await listMembersFn({ data: { companyId } });
      setMembers((data ?? []) as Member[]);
    } catch (e) {
      toast.error(await errMsg(e));
    } finally {
      setMembersLoading(false);
    }
  };

  const loadCompanyStudents = async (companyId: string) => {
    setStudentsLoading(true);
    setCompanyStudents([]);
    try {
      const data = await listStudentsFn({ data: { companyId } });
      setCompanyStudents((data ?? []) as CompanyStudent[]);
    } catch (e) {
      toast.error(await errMsg(e));
    } finally {
      setStudentsLoading(false);
    }
  };

  const loadPlanHistory = async (companyId: string) => {
    setPlanHistoryLoading(true);
    setPlanHistory([]);
    try {
      const data = await listPlanHistoryFn({ data: { companyId } });
      setPlanHistory((data ?? []) as PlanHistoryEntry[]);
    } catch (e) {
      toast.error(await errMsg(e));
    } finally {
      setPlanHistoryLoading(false);
    }
  };

  const loadValidityHistory = async (companyId: string) => {
    setValidityHistoryLoading(true);
    setValidityHistory([]);
    try {
      const data = await listValidityHistoryFn({ data: { companyId } });
      setValidityHistory((data ?? []) as ValidityHistoryEntry[]);
    } catch (e) {
      toast.error(await errMsg(e));
    } finally {
      setValidityHistoryLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const openSheet = (company: Company) => {
    setSheetCompany(company);
    setActiveTab("membros");
    setMembers([]);
    setCompanyStudents([]);
    setPlanHistory([]);
    setValidityHistory([]);
    loadMembers(company.id);
    loadCompanyStudents(company.id);
    loadPlanHistory(company.id);
    loadValidityHistory(company.id);
  };

  const closeSheet = () => {
    setSheetCompany(null);
    setMembers([]);
    setCompanyStudents([]);
    setUnassignedStudents([]);
    setPlanHistory([]);
    setValidityHistory([]);
  };

  // ── Create company ─────────────────────────────────────────────────────────

  const submitCreate = async () => {
    if (!cName.trim()) return toast.error("Informe o nome da empresa.");
    // Redundant with the disabled button below on purpose: the button state
    // is a UX convenience, this guard is what actually stops the request
    // from going out without an explicit plan/validade choice.
    if (!cPlan) return toast.error("Selecione um plano.");
    if (!cBillingCycle) return toast.error("Selecione a validade.");
    setCreating(true);
    try {
      await createFn({
        data: { name: cName.trim(), slug: cSlug.trim() || undefined, plan: cPlan, billingCycle: cBillingCycle },
      });
      toast.success("Empresa criada com sucesso.");
      setCName("");
      setCSlug("");
      setCPlan("");
      setCBillingCycle("");
      setCreateOpen(false);
      await load();
    } catch (e) {
      toast.error(await errMsg(e));
    } finally {
      setCreating(false);
    }
  };

  // ── Edit company ───────────────────────────────────────────────────────────

  const openEdit = (company: Company) => {
    setEName(company.name);
    setESlug(company.slug ?? "");
    setEStatus(company.status === "active" ? "active" : "inactive");
    setEditTarget(company);
  };

  const submitEdit = async () => {
    if (!editTarget || !eName.trim()) return toast.error("Informe o nome da empresa.");
    setEditing(true);
    try {
      await updateFn({
        data: { id: editTarget.id, name: eName.trim(), slug: eSlug.trim() || undefined, status: eStatus },
      });
      toast.success("Empresa atualizada.");
      setEditTarget(null);
      await load();
      if (sheetCompany?.id === editTarget.id) {
        setSheetCompany((prev) => prev
          ? { ...prev, name: eName.trim(), slug: eSlug.trim() || null, status: eStatus }
          : prev,
        );
      }
    } catch (e) {
      toast.error(await errMsg(e));
    } finally {
      setEditing(false);
    }
  };

  // ── Change plan ────────────────────────────────────────────────────────────
  // Deliberately separate from submitEdit above: a plan change always goes
  // through updateCompanyPlan (RPC update_company_plan), which is the only
  // path that pairs the change with a company_plan_history row, atomically.

  const openPlanChange = (company: Company) => {
    setPcReason("");
    setPlanChangeTarget(company);
  };

  const submitPlanChange = async () => {
    if (!planChangeTarget) return;
    const nextPlan: CompanyPlan = planChangeTarget.plan === "basico" ? "completo" : "basico";
    const decision = decidePlanChange(planChangeTarget.plan, nextPlan);
    if (!decision.ok) return toast.error(decision.error ?? "Alteração inválida.");

    setChangingPlan(true);
    try {
      await updatePlanFn({
        data: {
          companyId: planChangeTarget.id,
          plan: nextPlan,
          reason: pcReason.trim() || undefined,
        },
      });
      toast.success(
        decision.direction === "upgrade"
          ? `Empresa atualizada para o ${COMPANY_PLAN_LABEL.completo}.`
          : `Empresa alterada para o ${COMPANY_PLAN_LABEL.basico}.`,
      );
      const updated = { ...planChangeTarget, plan: nextPlan };
      setPlanChangeTarget(null);
      setPcReason("");
      await load();
      if (sheetCompany?.id === updated.id) {
        setSheetCompany(updated);
        await loadPlanHistory(updated.id);
      }
    } catch (e) {
      toast.error(await errMsg(e));
    } finally {
      setChangingPlan(false);
    }
  };

  // ── Renew access ───────────────────────────────────────────────────────────
  // Único caminho que move companies.expires_at para frente. O novo
  // vencimento mostrado no diálogo (previewRenewal) é só uma prévia — quem
  // calcula de fato é renew_company_access (RPC), a partir do valor que ele
  // mesmo lê no banco, nunca do que este componente envia.

  const openRenew = (company: Company) => {
    setRenewReason("");
    setRenewCycle("");
    setRenewTarget(company);
  };

  const submitRenew = async () => {
    if (!renewTarget) return;
    if (!renewCycle) return toast.error("Selecione o ciclo de renovação.");
    setRenewing(true);
    try {
      const result = await renewFn({
        data: {
          companyId: renewTarget.id,
          billingCycle: renewCycle,
          reason: renewReason.trim() || undefined,
        },
      });
      toast.success("Acesso renovado com sucesso.");
      const updated = result
        ? { ...renewTarget, billing_cycle: result.billing_cycle, expires_at: result.expires_at }
        : renewTarget;
      setRenewTarget(null);
      setRenewCycle("");
      setRenewReason("");
      await load();
      if (sheetCompany?.id === updated.id) {
        setSheetCompany(updated);
        await loadValidityHistory(updated.id);
      }
    } catch (e) {
      toast.error(await errMsg(e));
    } finally {
      setRenewing(false);
    }
  };

  // ── Add member ─────────────────────────────────────────────────────────────

  const submitAddMember = async () => {
    if (!sheetCompany || !amUserId) return toast.error("Selecione um usuário.");
    setAddingMember(true);
    try {
      await addMemberFn({ data: { companyId: sheetCompany.id, userId: amUserId, role: amRole } });
      toast.success("Membro adicionado.");
      setAmUserId(""); setAmRole("coach"); setAddMemberOpen(false);
      await loadMembers(sheetCompany.id);
    } catch (e) {
      toast.error(await errMsg(e));
    } finally {
      setAddingMember(false);
    }
  };

  // ── Remove member ──────────────────────────────────────────────────────────

  const confirmRemoveMember = async () => {
    if (!sheetCompany || !removeTarget) return;
    setRemovingMember(true);
    try {
      await removeMemberFn({ data: { companyId: sheetCompany.id, userId: removeTarget.user_id } });
      toast.success("Membro removido.");
      setRemoveTarget(null);
      await loadMembers(sheetCompany.id);
    } catch (e) {
      toast.error(await errMsg(e));
    } finally {
      setRemovingMember(false);
    }
  };

  // ── Update member role ─────────────────────────────────────────────────────

  const changeRole = async (member: Member, role: CompanyRole) => {
    if (!sheetCompany || role === member.role) return;
    setRoleChanging(member.user_id);
    try {
      await updateRoleFn({ data: { companyId: sheetCompany.id, userId: member.user_id, role } });
      toast.success("Papel atualizado.");
      await loadMembers(sheetCompany.id);
    } catch (e) {
      toast.error(await errMsg(e));
    } finally {
      setRoleChanging(null);
    }
  };

  // ── Update member permissions ──────────────────────────────────────────────

  const changePermissions = async (
    member: Member,
    patch: { canManageStudents?: boolean; canManageTraining?: boolean },
  ) => {
    if (!sheetCompany) return;
    setPermChanging(member.user_id);
    try {
      await updatePermsFn({
        data: {
          companyId: sheetCompany.id,
          userId: member.user_id,
          canManageStudents: patch.canManageStudents ?? member.can_manage_students,
          canManageTraining: patch.canManageTraining ?? member.can_manage_training,
        },
      });
      toast.success("Permissões atualizadas.");
      await loadMembers(sheetCompany.id);
    } catch (e) {
      toast.error(await errMsg(e));
    } finally {
      setPermChanging(null);
    }
  };

  // ── Add student ────────────────────────────────────────────────────────────

  const openAddStudent = async () => {
    setStudentToAdd("");
    setUnassignedStudents([]);
    setAddStudentOpen(true);
    setUnassignedLoading(true);
    try {
      const data = await listUnassignedFn();
      setUnassignedStudents((data ?? []) as UnassignedStudent[]);
    } catch (e) {
      toast.error(await errMsg(e));
    } finally {
      setUnassignedLoading(false);
    }
  };

  const submitAddStudent = async () => {
    if (!sheetCompany || !studentToAdd) return toast.error("Selecione um aluno.");
    setAddingStudent(true);
    try {
      await addStudentFn({ data: { companyId: sheetCompany.id, studentId: studentToAdd } });
      toast.success("Aluno vinculado à empresa.");
      setStudentToAdd(""); setAddStudentOpen(false);
      await loadCompanyStudents(sheetCompany.id);
    } catch (e) {
      toast.error(await errMsg(e));
    } finally {
      setAddingStudent(false);
    }
  };

  // ── Remove student ─────────────────────────────────────────────────────────

  const confirmRemoveStudent = async () => {
    if (!sheetCompany || !removeStudentTarget) return;
    setRemovingStudent(true);
    try {
      await removeStudentFn({ data: { studentId: removeStudentTarget.id } });
      toast.success("Aluno desvinculado da empresa.");
      setRemoveStudentTarget(null);
      await loadCompanyStudents(sheetCompany.id);
    } catch (e) {
      toast.error(await errMsg(e));
    } finally {
      setRemovingStudent(false);
    }
  };

  // ── Vincular/transferir treinador ─────────────────────────────────────────

  const openTransfer = async () => {
    setTransferOpen(true);
    setSelectedCoach(null);
    setTransferRole("");
    setCoachStudents([]);
    setSelectedStudentIds(new Set());
    setTransferCoachesLoading(true);
    try {
      const data = await listTransferableCoachesFn();
      setTransferCoaches((data ?? []) as TransferableCoach[]);
    } catch (e) {
      toast.error(await errMsg(e));
    } finally {
      setTransferCoachesLoading(false);
    }
  };

  const selectCoachForTransfer = async (coach: TransferableCoach) => {
    setSelectedCoach(coach);
    setCoachPickerOpen(false);
    setTransferRole("");
    setSelectedStudentIds(new Set());
    setCoachStudentsLoading(true);
    try {
      const data = await listCoachStudentsFn({ data: { coachUserId: coach.userId } });
      const rows = (data ?? []) as CoachStudent[];
      setCoachStudents(rows);
      // Default: todos selecionados (transferência completa é o caso comum);
      // o aviso na tela deixa claro que quem for desmarcado fica na empresa antiga.
      setSelectedStudentIds(new Set(rows.map((s) => s.id)));
    } catch (e) {
      toast.error(await errMsg(e));
    } finally {
      setCoachStudentsLoading(false);
    }
  };

  const toggleStudentForTransfer = (id: string) => {
    setSelectedStudentIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const submitTransfer = async () => {
    if (!sheetCompany || !selectedCoach) return toast.error("Selecione um treinador.");
    if (!transferRole) return toast.error("Selecione o papel do treinador na empresa.");
    setTransferring(true);
    try {
      const result = await transferCoachFn({
        data: {
          coachUserId: selectedCoach.userId,
          targetCompanyId: sheetCompany.id,
          role: transferRole,
          studentIds: Array.from(selectedStudentIds),
        },
      });
      const n = result?.students_transferred ?? 0;
      toast.success(
        `Treinador vinculado como ${ROLE_LABEL[transferRole]}${n > 0 ? ` — ${n} aluno(s) transferido(s)` : ""}.`,
      );
      setTransferOpen(false);
      await Promise.all([loadMembers(sheetCompany.id), loadCompanyStudents(sheetCompany.id)]);
    } catch (e) {
      toast.error(await errMsg(e));
    } finally {
      setTransferring(false);
    }
  };

  // ── Derived state ──────────────────────────────────────────────────────────

  const memberUserIds = new Set(members.map((m) => m.user_id));
  const availableUsers = allUsers.filter((u) => !memberUserIds.has(u.id));

  // Empresa vencida/inativa continua aparecendo normalmente aqui (gestão e
  // renovação), mas nunca como destino elegível para vincular/transferir
  // usuários — ver EXPIRED_DESTINATION_TOOLTIP acima.
  const sheetCompanyIsEligibleDestination =
    !!sheetCompany && isCompanyAccessActive({ status: sheetCompany.status, expiresAt: sheetCompany.expires_at });

  // Busca de empresas: sem diferenciar maiúsculas/minúsculas, ignorando
  // espaços extras, por nome da empresa OU e-mail de qualquer membro
  // vinculado (matchesCompanySearch é pura e testada isoladamente em
  // tests/unit/company-search.test.ts). Tudo já está carregado
  // (listCompanies não pagina), então o filtro é local e atualiza a cada
  // tecla, sem round-trip ao servidor.
  const filteredCompanies = companies.filter((c) => matchesCompanySearch(c, companySearch));

  // ── Render ─────────────────────────────────────────────────────────────────

  return (
    <div className="space-y-6 max-w-6xl">
      {/* Header */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-3xl font-display font-bold">Empresas</h1>
          <p className="text-muted-foreground">Gerencie empresas, treinadores e alunos.</p>
        </div>
        <Button onClick={() => setCreateOpen(true)}>
          <Plus className="size-4 mr-2" /> Criar empresa
        </Button>
      </div>

      {/* Busca de empresas */}
      {!loading && companies.length > 0 && (
        <div className="relative max-w-md">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
          <Input
            placeholder="Buscar por nome da empresa ou e-mail de um membro…"
            value={companySearch}
            onChange={(e) => setCompanySearch(e.target.value)}
            className="pl-9"
          />
        </div>
      )}

      {/* Companies table */}
      <Card>
        <CardContent className="pt-6">
          {loading ? (
            <div className="flex items-center gap-2 py-8 text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Carregando…
            </div>
          ) : companies.length === 0 ? (
            <div className="py-12 text-center">
              <Building2 className="size-10 mx-auto text-muted-foreground mb-3" />
              <p className="font-semibold">Nenhuma empresa cadastrada ainda</p>
              <p className="text-sm text-muted-foreground mt-1">Crie a primeira empresa para começar.</p>
              <Button className="mt-4" onClick={() => setCreateOpen(true)}>
                <Plus className="size-4 mr-2" /> Criar empresa
              </Button>
            </div>
          ) : filteredCompanies.length === 0 ? (
            <div className="py-12 text-center">
              <Search className="size-10 mx-auto text-muted-foreground mb-3" />
              <p className="font-semibold">Nenhuma empresa encontrada</p>
              <p className="text-sm text-muted-foreground mt-1">
                Nenhum nome de empresa ou e-mail de membro corresponde a "{companySearch.trim()}".
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Nome</TableHead>
                    <TableHead>Slug</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Plano</TableHead>
                    <TableHead>Validade</TableHead>
                    <TableHead>Vencimento</TableHead>
                    <TableHead>Acesso</TableHead>
                    <TableHead>Criada em</TableHead>
                    <TableHead className="text-right">Ações</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredCompanies.map((c) => (
                    <TableRow key={c.id}>
                      <TableCell className="font-medium">{c.name}</TableCell>
                      <TableCell className="font-mono text-sm text-muted-foreground">
                        {c.slug ?? "—"}
                      </TableCell>
                      <TableCell>{statusBadge(c.status)}</TableCell>
                      <TableCell>{planBadge(c.plan)}</TableCell>
                      <TableCell className="text-sm">{BILLING_CYCLE_LABEL[c.billing_cycle]}</TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {formatDateTime(c.expires_at)}
                      </TableCell>
                      <TableCell>{accessBadge(c)}</TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {new Date(c.created_at).toLocaleDateString("pt-BR")}
                      </TableCell>
                      <TableCell className="text-right space-x-1">
                        <Button size="sm" variant="ghost" onClick={() => openSheet(c)}>
                          <Users className="size-4 mr-1" /> Gerenciar
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => openRenew(c)}>
                          <RefreshCw className="size-4 mr-1" /> Renovar
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => openEdit(c)}>
                          <Pencil className="size-4" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* ── Company detail sheet ───────────────────────────────────────────── */}
      <Sheet open={!!sheetCompany} onOpenChange={(v) => !v && closeSheet()}>
        <SheetContent className="w-full sm:max-w-2xl overflow-y-auto flex flex-col gap-0 p-0">
          {/* Sheet header */}
          <SheetHeader className="px-6 pt-6 pb-4 border-b">
            <SheetTitle className="flex items-center gap-3">
              <Building2 className="size-5 shrink-0" />
              <span className="truncate">{sheetCompany?.name}</span>
              {sheetCompany && statusBadge(sheetCompany.status)}
              {sheetCompany && planBadge(sheetCompany.plan)}
              {sheetCompany && accessBadge(sheetCompany)}
            </SheetTitle>
            {sheetCompany && (
              <p className="text-xs text-muted-foreground flex items-center gap-1.5">
                <CalendarClock className="size-3.5" />
                {BILLING_CYCLE_LABEL[sheetCompany.billing_cycle]} · vence em {formatDateTime(sheetCompany.expires_at)}
              </p>
            )}
            {sheetCompany && (
              <div className="pt-1 flex gap-2 flex-wrap">
                <Button size="sm" variant="outline" onClick={() => openEdit(sheetCompany)}>
                  <Pencil className="size-3.5 mr-1" /> Editar empresa
                </Button>
                <Button size="sm" variant="outline" onClick={() => openPlanChange(sheetCompany)}>
                  {sheetCompany.plan === "basico" ? (
                    <TrendingUp className="size-3.5 mr-1" />
                  ) : (
                    <TrendingDown className="size-3.5 mr-1" />
                  )}
                  Alterar plano
                </Button>
                <Button size="sm" variant="outline" onClick={() => openRenew(sheetCompany)}>
                  <RefreshCw className="size-3.5 mr-1" /> Renovar acesso
                </Button>
              </div>
            )}
          </SheetHeader>

          {/* Tabs */}
          <Tabs
            value={activeTab}
            onValueChange={(v) => setActiveTab(v as "membros" | "alunos" | "plano" | "validade")}
            className="flex-1 flex flex-col"
          >
            <TabsList className="mx-6 mt-4 mb-0 w-fit">
              <TabsTrigger value="membros">
                <Users className="size-3.5 mr-1.5" />
                Membros ({members.length})
              </TabsTrigger>
              <TabsTrigger value="alunos">
                <GraduationCap className="size-3.5 mr-1.5" />
                Alunos ({companyStudents.length})
              </TabsTrigger>
              <TabsTrigger value="plano">
                <History className="size-3.5 mr-1.5" />
                Histórico de plano
              </TabsTrigger>
              <TabsTrigger value="validade">
                <CalendarClock className="size-3.5 mr-1.5" />
                Histórico de validade
              </TabsTrigger>
            </TabsList>

            {/* ── Tab: Membros ─────────────────────────────────────────────── */}
            <TabsContent value="membros" className="flex-1 px-6 pt-4 pb-6">
              <div className="flex items-center justify-between mb-3 gap-2 flex-wrap">
                <p className="text-sm text-muted-foreground">Treinadores e gestores desta empresa.</p>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void openTransfer()}
                    disabled={!sheetCompanyIsEligibleDestination}
                    title={!sheetCompanyIsEligibleDestination ? EXPIRED_DESTINATION_TOOLTIP : undefined}
                  >
                    <ArrowRightLeft className="size-4 mr-1" /> Vincular treinador
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => { setAmUserId(""); setAmRole("coach"); setAddMemberOpen(true); }}
                    disabled={availableUsers.length === 0 || !sheetCompanyIsEligibleDestination}
                    title={
                      !sheetCompanyIsEligibleDestination
                        ? EXPIRED_DESTINATION_TOOLTIP
                        : availableUsers.length === 0
                          ? "Todos os usuários já são membros"
                          : undefined
                    }
                  >
                    <UserPlus className="size-4 mr-1" /> Adicionar
                  </Button>
                </div>
              </div>

              {membersLoading ? (
                <div className="flex items-center gap-2 py-8 text-muted-foreground">
                  <Loader2 className="size-4 animate-spin" /> Carregando membros…
                </div>
              ) : members.length === 0 ? (
                <p className="text-sm text-muted-foreground py-4">
                  Nenhum membro ainda. Adicione um treinador para começar.
                </p>
              ) : (
                <TooltipProvider>
                <div className="overflow-x-auto">
                <Table className="min-w-[600px]">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Nome / Email</TableHead>
                      <TableHead>Papel</TableHead>
                      <TableHead>Permissões</TableHead>
                      <TableHead className="text-right">Ações</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {members.map((m) => {
                      const isRoleChanging = roleChanging === m.user_id;
                      const isPermChanging = permChanging === m.user_id;
                      const isAdminRole = m.role === "owner" || m.role === "admin";
                      return (
                        <TableRow key={m.id}>
                          <TableCell>
                            <p className="font-medium text-sm">{m.full_name ?? "—"}</p>
                            <p className="text-xs text-muted-foreground">{m.email}</p>
                          </TableCell>
                          <TableCell>
                            {isRoleChanging ? (
                              <Loader2 className="size-4 animate-spin text-muted-foreground" />
                            ) : (
                              <Select
                                value={m.role}
                                onValueChange={(v) => changeRole(m, v as CompanyRole)}
                              >
                                <SelectTrigger className="w-[130px] h-8 text-xs">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="owner">{ROLE_LABEL.owner}</SelectItem>
                                  <SelectItem value="admin">{ROLE_LABEL.admin}</SelectItem>
                                  <SelectItem value="coach">{ROLE_LABEL.coach}</SelectItem>
                                </SelectContent>
                              </Select>
                            )}
                          </TableCell>
                          <TableCell>
                            {isAdminRole ? (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Badge variant="secondary" className="text-xs cursor-default">
                                    Acesso administrativo
                                  </Badge>
                                </TooltipTrigger>
                                <TooltipContent side="top" className="max-w-56 text-xs">
                                  Owner e Admin têm todas as permissões automaticamente pelo papel — os toggles não se aplicam.
                                </TooltipContent>
                              </Tooltip>
                            ) : isPermChanging ? (
                              <Loader2 className="size-4 animate-spin text-muted-foreground" />
                            ) : (
                              <div className="flex flex-col gap-1.5">
                                <label className="flex items-center gap-2 cursor-pointer">
                                  <Switch
                                    checked={m.can_manage_students}
                                    onCheckedChange={(v) =>
                                      changePermissions(m, { canManageStudents: v })
                                    }
                                    className="scale-75 origin-left"
                                  />
                                  <span className="text-xs text-muted-foreground">Alunos</span>
                                </label>
                                <label className="flex items-center gap-2 cursor-pointer">
                                  <Switch
                                    checked={m.can_manage_training}
                                    onCheckedChange={(v) =>
                                      changePermissions(m, { canManageTraining: v })
                                    }
                                    className="scale-75 origin-left"
                                  />
                                  <span className="text-xs text-muted-foreground">Treinos</span>
                                </label>
                              </div>
                            )}
                          </TableCell>
                          <TableCell className="text-right">
                            <Button
                              size="icon" variant="ghost"
                              className="text-destructive hover:text-destructive hover:bg-destructive/10 size-9"
                              onClick={() => setRemoveTarget(m)}
                            >
                              <Trash2 className="size-4" />
                            </Button>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
                </div>
                </TooltipProvider>
              )}
            </TabsContent>

            {/* ── Tab: Alunos ──────────────────────────────────────────────── */}
            <TabsContent value="alunos" className="flex-1 px-6 pt-4 pb-6">
              <div className="flex items-center justify-between mb-3">
                <p className="text-sm text-muted-foreground">Alunos vinculados a esta empresa.</p>
                <Button size="sm" onClick={openAddStudent}>
                  <UserPlus className="size-4 mr-1" /> Vincular aluno
                </Button>
              </div>

              {studentsLoading ? (
                <div className="flex items-center gap-2 py-8 text-muted-foreground">
                  <Loader2 className="size-4 animate-spin" /> Carregando alunos…
                </div>
              ) : companyStudents.length === 0 ? (
                <div className="py-8 text-center">
                  <GraduationCap className="size-8 mx-auto text-muted-foreground mb-2" />
                  <p className="text-sm text-muted-foreground">
                    Nenhum aluno vinculado ainda.
                  </p>
                  <Button size="sm" variant="outline" className="mt-3" onClick={openAddStudent}>
                    <UserPlus className="size-4 mr-1" /> Vincular primeiro aluno
                  </Button>
                </div>
              ) : (
                <div className="overflow-x-auto">
                <Table className="min-w-[480px]">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Aluno</TableHead>
                      <TableHead>Telefone</TableHead>
                      <TableHead>Treinador</TableHead>
                      <TableHead className="text-right">Ações</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {companyStudents.map((s) => (
                      <TableRow key={s.id}>
                        <TableCell>
                          <p className="font-medium text-sm">{s.full_name}</p>
                          {s.email && (
                            <p className="text-xs text-muted-foreground">{s.email}</p>
                          )}
                        </TableCell>
                        <TableCell className="text-sm text-muted-foreground">
                          {s.phone ?? "—"}
                        </TableCell>
                        <TableCell className="text-sm text-muted-foreground">
                          {s.coach_name ?? <span className="italic">Sem treinador</span>}
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            size="icon" variant="ghost"
                            className="text-destructive hover:text-destructive hover:bg-destructive/10 size-9"
                            onClick={() => setRemoveStudentTarget(s)}
                            title="Desvincular aluno"
                          >
                            <Trash2 className="size-4" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                </div>
              )}
            </TabsContent>

            {/* ── Tab: Histórico de plano ──────────────────────────────────── */}
            <TabsContent value="plano" className="flex-1 px-6 pt-4 pb-6">
              <p className="text-sm text-muted-foreground mb-3">
                Histórico permanente de alterações do plano comercial desta empresa. Visível
                apenas para administradores globais.
              </p>

              {planHistoryLoading ? (
                <div className="flex items-center gap-2 py-8 text-muted-foreground">
                  <Loader2 className="size-4 animate-spin" /> Carregando histórico…
                </div>
              ) : planHistory.length === 0 ? (
                <p className="text-sm text-muted-foreground py-4">
                  Nenhuma alteração de plano registrada ainda.
                </p>
              ) : (
                <ul className="space-y-3">
                  {planHistory.map((h) => (
                    <li key={h.id} className="rounded-lg border p-3 text-sm">
                      <div className="flex items-center gap-2 flex-wrap">
                        {h.previous_plan ? (
                          <>
                            <Badge variant="outline">{COMPANY_PLAN_LABEL[h.previous_plan]}</Badge>
                            <span className="text-muted-foreground">→</span>
                          </>
                        ) : (
                          <span className="text-muted-foreground text-xs">Plano inicial:</span>
                        )}
                        {planBadge(h.new_plan)}
                        <Badge variant="secondary" className="text-xs">
                          {ORIGIN_LABEL[h.origin]}
                        </Badge>
                      </div>
                      <p className="text-xs text-muted-foreground mt-2">
                        {new Date(h.created_at).toLocaleString("pt-BR")} · por{" "}
                        {h.changed_by_name ?? h.changed_by_email ?? "—"}
                      </p>
                      {h.reason && <p className="text-sm mt-1.5">"{h.reason}"</p>}
                    </li>
                  ))}
                </ul>
              )}
            </TabsContent>

            {/* ── Tab: Histórico de validade ───────────────────────────────── */}
            <TabsContent value="validade" className="flex-1 px-6 pt-4 pb-6">
              <p className="text-sm text-muted-foreground mb-3">
                Histórico permanente de criação/renovação de validade desta empresa. Visível
                apenas para administradores globais.
              </p>

              {validityHistoryLoading ? (
                <div className="flex items-center gap-2 py-8 text-muted-foreground">
                  <Loader2 className="size-4 animate-spin" /> Carregando histórico…
                </div>
              ) : validityHistory.length === 0 ? (
                <p className="text-sm text-muted-foreground py-4">
                  Nenhuma alteração de validade registrada ainda.
                </p>
              ) : (
                <ul className="space-y-3">
                  {validityHistory.map((h) => (
                    <li key={h.id} className="rounded-lg border p-3 text-sm">
                      <div className="flex items-center gap-2 flex-wrap">
                        {h.previous_expires_at ? (
                          <>
                            <Badge variant="outline">{formatDateTime(h.previous_expires_at)}</Badge>
                            <span className="text-muted-foreground">→</span>
                          </>
                        ) : (
                          <span className="text-muted-foreground text-xs">Vencimento inicial:</span>
                        )}
                        <Badge className="bg-emerald-600 hover:bg-emerald-600 text-white">
                          {formatDateTime(h.new_expires_at)}
                        </Badge>
                        <Badge variant="secondary" className="text-xs">
                          {BILLING_CYCLE_LABEL[h.billing_cycle]}
                        </Badge>
                        <Badge variant="secondary" className="text-xs">
                          {VALIDITY_ORIGIN_LABEL[h.origin]}
                        </Badge>
                      </div>
                      <p className="text-xs text-muted-foreground mt-2">
                        {formatDateTime(h.created_at)} · por{" "}
                        {h.changed_by_name ?? h.changed_by_email ?? "—"}
                      </p>
                      {h.reason && <p className="text-sm mt-1.5">"{h.reason}"</p>}
                    </li>
                  ))}
                </ul>
              )}
            </TabsContent>
          </Tabs>
        </SheetContent>
      </Sheet>

      {/* ── Create company dialog ──────────────────────────────────────────── */}
      <Dialog
        open={createOpen}
        onOpenChange={(v) => {
          if (!v) {
            setCName("");
            setCSlug("");
            setCPlan("");
            setCBillingCycle("");
          }
          setCreateOpen(v);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Criar empresa</DialogTitle>
            <DialogDescription>Adicione uma nova empresa/assessoria ao sistema.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="cname">Nome da empresa *</Label>
              <Input
                id="cname" value={cName} onChange={(e) => setCName(e.target.value)}
                placeholder="Ex.: Assessoria Correr Sempre"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="cslug">
                Slug <span className="text-muted-foreground font-normal text-xs">(opcional, identificador único)</span>
              </Label>
              <Input
                id="cslug" value={cSlug}
                onChange={(e) => setCSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))}
                placeholder="ex.: correr-sempre"
              />
              <p className="text-xs text-muted-foreground">Somente letras minúsculas, números e hífens.</p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="cplan">Plano *</Label>
              {/* Sem valor inicial: nenhum SelectItem é pré-selecionado, então o
                  placeholder fica visível até o admin escolher explicitamente. */}
              <Select value={cPlan} onValueChange={(v) => setCPlan(v as CompanyPlan)}>
                <SelectTrigger id="cplan">
                  <SelectValue placeholder="Selecione um plano…" />
                </SelectTrigger>
                <SelectContent>
                  {COMPANY_PLAN_VALUES.map((p) => (
                    <SelectItem key={p} value={p}>
                      {COMPANY_PLAN_LABEL[p]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                Não há plano padrão — a escolha é obrigatória para criar a empresa.
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="cbillingcycle">Validade *</Label>
              {/* Mesmo raciocínio do plano acima: sem valor inicial, escolha obrigatória. */}
              <Select value={cBillingCycle} onValueChange={(v) => setCBillingCycle(v as BillingCycle)}>
                <SelectTrigger id="cbillingcycle">
                  <SelectValue placeholder="Selecione a validade…" />
                </SelectTrigger>
                <SelectContent>
                  {BILLING_CYCLE_VALUES.map((c) => (
                    <SelectItem key={c} value={c}>
                      {BILLING_CYCLE_LABEL[c]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                Não há validade padrão — o vencimento é calculado no servidor a partir de hoje + o ciclo escolhido.
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setCName("");
                setCSlug("");
                setCPlan("");
                setCBillingCycle("");
                setCreateOpen(false);
              }}
            >
              Cancelar
            </Button>
            <Button onClick={submitCreate} disabled={creating || !cName.trim() || !cPlan || !cBillingCycle}>
              {creating ? <Loader2 className="size-4 mr-2 animate-spin" /> : <Plus className="size-4 mr-2" />}
              {creating ? "Criando…" : "Criar empresa"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Edit company dialog ────────────────────────────────────────────── */}
      <Dialog open={!!editTarget} onOpenChange={(v) => !v && setEditTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Editar empresa</DialogTitle>
            <DialogDescription>Editando <strong>{editTarget?.name}</strong></DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="ename">Nome da empresa *</Label>
              <Input id="ename" value={eName} onChange={(e) => setEName(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="eslug">
                Slug <span className="text-muted-foreground font-normal text-xs">(opcional)</span>
              </Label>
              <Input
                id="eslug" value={eSlug}
                onChange={(e) => setESlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))}
                placeholder="ex.: correr-sempre"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="estatus">Status</Label>
              <Select value={eStatus} onValueChange={(v) => setEStatus(v as CompanyStatus)}>
                <SelectTrigger id="estatus"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">Ativa</SelectItem>
                  <SelectItem value="inactive">Inativa</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditTarget(null)} disabled={editing}>Cancelar</Button>
            <Button onClick={submitEdit} disabled={editing}>
              {editing && <Loader2 className="size-4 mr-2 animate-spin" />}
              {editing ? "Salvando…" : "Salvar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Change plan dialog ─────────────────────────────────────────────── */}
      <Dialog
        open={!!planChangeTarget}
        onOpenChange={(v) => {
          if (!v) {
            setPlanChangeTarget(null);
            setPcReason("");
          }
        }}
      >
        <DialogContent>
          {planChangeTarget &&
            (() => {
              const nextPlan: CompanyPlan = planChangeTarget.plan === "basico" ? "completo" : "basico";
              const decision = decidePlanChange(planChangeTarget.plan, nextPlan);
              const isUpgrade = decision.direction === "upgrade";
              return (
                <>
                  <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                      {isUpgrade ? (
                        <TrendingUp className="size-4 text-emerald-600" />
                      ) : (
                        <TrendingDown className="size-4 text-amber-600" />
                      )}
                      {isUpgrade ? "Fazer upgrade de plano?" : "Fazer downgrade de plano?"}
                    </DialogTitle>
                    <DialogDescription>
                      Alterar <strong>{planChangeTarget.name}</strong> de{" "}
                      <strong>{COMPANY_PLAN_LABEL[planChangeTarget.plan]}</strong> para{" "}
                      <strong>{COMPANY_PLAN_LABEL[nextPlan]}</strong>.
                      {!isUpgrade && (
                        <>
                          {" "}
                          Planilhas de distâncias que deixarem de estar disponíveis no Plano
                          Básico permanecem preservadas — nada é apagado por esta alteração.
                        </>
                      )}
                    </DialogDescription>
                  </DialogHeader>
                  <div className="space-y-2">
                    <Label htmlFor="pcreason">
                      Motivo <span className="text-muted-foreground font-normal text-xs">(opcional)</span>
                    </Label>
                    <Textarea
                      id="pcreason" value={pcReason} onChange={(e) => setPcReason(e.target.value)}
                      placeholder="Ex.: Solicitado pelo cliente por telefone."
                    />
                  </div>
                  <DialogFooter>
                    <Button
                      variant="outline"
                      onClick={() => {
                        setPlanChangeTarget(null);
                        setPcReason("");
                      }}
                      disabled={changingPlan}
                    >
                      Cancelar
                    </Button>
                    <Button onClick={submitPlanChange} disabled={changingPlan}>
                      {changingPlan && <Loader2 className="size-4 mr-2 animate-spin" />}
                      {changingPlan
                        ? "Alterando…"
                        : isUpgrade
                          ? "Confirmar upgrade"
                          : "Confirmar downgrade"}
                    </Button>
                  </DialogFooter>
                </>
              );
            })()}
        </DialogContent>
      </Dialog>

      {/* ── Renew access dialog ────────────────────────────────────────────── */}
      <Dialog
        open={!!renewTarget}
        onOpenChange={(v) => {
          if (!v) {
            setRenewTarget(null);
            setRenewCycle("");
            setRenewReason("");
          }
        }}
      >
        <DialogContent>
          {renewTarget && (() => {
            const currentExpiresAt = new Date(renewTarget.expires_at);
            const preview = renewCycle ? previewRenewal(currentExpiresAt, renewCycle) : null;
            return (
              <>
                <DialogHeader>
                  <DialogTitle className="flex items-center gap-2">
                    <RefreshCw className="size-4" /> Renovar acesso
                  </DialogTitle>
                  <DialogDescription>
                    Renovando o acesso de <strong>{renewTarget.name}</strong>.
                    {preview?.wasExpired && (
                      <>
                        {" "}
                        Esta empresa já está vencida — a nova validade parte de <strong>agora</strong>, não do
                        vencimento anterior.
                      </>
                    )}
                  </DialogDescription>
                </DialogHeader>
                <div className="space-y-4">
                  <div className="rounded-md border p-3 text-sm space-y-1">
                    <p>
                      <span className="text-muted-foreground">Vencimento atual: </span>
                      {formatDateTime(renewTarget.expires_at)}
                    </p>
                    <p>
                      <span className="text-muted-foreground">Período escolhido: </span>
                      {renewCycle ? BILLING_CYCLE_LABEL[renewCycle] : "—"}
                    </p>
                    <p className="font-medium">
                      <span className="text-muted-foreground font-normal">Novo vencimento calculado: </span>
                      {preview ? formatDateTime(preview.newExpiresAt.toISOString()) : "—"}
                    </p>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="renewcycle">Ciclo de renovação *</Label>
                    <Select value={renewCycle} onValueChange={(v) => setRenewCycle(v as BillingCycle)}>
                      <SelectTrigger id="renewcycle">
                        <SelectValue placeholder="Selecione o ciclo…" />
                      </SelectTrigger>
                      <SelectContent>
                        {BILLING_CYCLE_VALUES.map((c) => (
                          <SelectItem key={c} value={c}>
                            {BILLING_CYCLE_LABEL[c]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground">
                      Pode ser diferente do ciclo atual ({BILLING_CYCLE_LABEL[renewTarget.billing_cycle]}).
                    </p>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="renewreason">
                      Motivo <span className="text-muted-foreground font-normal text-xs">(opcional)</span>
                    </Label>
                    <Textarea
                      id="renewreason" value={renewReason} onChange={(e) => setRenewReason(e.target.value)}
                      placeholder="Ex.: Pagamento confirmado por transferência."
                    />
                  </div>
                </div>
                <DialogFooter>
                  <Button
                    variant="outline"
                    onClick={() => {
                      setRenewTarget(null);
                      setRenewCycle("");
                      setRenewReason("");
                    }}
                    disabled={renewing}
                  >
                    Cancelar
                  </Button>
                  <Button onClick={submitRenew} disabled={renewing || !renewCycle}>
                    {renewing && <Loader2 className="size-4 mr-2 animate-spin" />}
                    {renewing ? "Renovando…" : "Confirmar renovação"}
                  </Button>
                </DialogFooter>
              </>
            );
          })()}
        </DialogContent>
      </Dialog>

      {/* ── Add member dialog ──────────────────────────────────────────────── */}
      <Dialog open={addMemberOpen} onOpenChange={(v) => { if (!v) { setAmUserId(""); setAmRole("coach"); } setAddMemberOpen(v); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Adicionar membro</DialogTitle>
            <DialogDescription>
              Adicionar usuário à empresa <strong>{sheetCompany?.name}</strong>
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="amuser">Usuário *</Label>
              <Select value={amUserId} onValueChange={setAmUserId}>
                <SelectTrigger id="amuser">
                  <SelectValue placeholder="Selecione um usuário…" />
                </SelectTrigger>
                <SelectContent className="max-h-56">
                  {availableUsers.map((u) => (
                    <SelectItem key={u.id} value={u.id}>
                      <span className="font-medium">{u.full_name ?? u.email}</span>
                      {u.full_name && (
                        <span className="ml-2 text-muted-foreground text-xs">{u.email}</span>
                      )}
                    </SelectItem>
                  ))}
                  {availableUsers.length === 0 && (
                    <div className="p-2 text-sm text-muted-foreground text-center">
                      Todos os usuários já são membros.
                    </div>
                  )}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="amrole">Papel na empresa</Label>
              <Select value={amRole} onValueChange={(v) => setAmRole(v as CompanyRole)}>
                <SelectTrigger id="amrole"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="owner">{ROLE_LABEL.owner}</SelectItem>
                  <SelectItem value="admin">{ROLE_LABEL.admin}</SelectItem>
                  <SelectItem value="coach">{ROLE_LABEL.coach}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setAmUserId(""); setAmRole("coach"); setAddMemberOpen(false); }}>
              Cancelar
            </Button>
            <Button onClick={submitAddMember} disabled={addingMember || !amUserId}>
              {addingMember ? <Loader2 className="size-4 mr-2 animate-spin" /> : <UserPlus className="size-4 mr-2" />}
              {addingMember ? "Adicionando…" : "Adicionar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Remove member confirmation ─────────────────────────────────────── */}
      <AlertDialog open={!!removeTarget} onOpenChange={(v) => !v && setRemoveTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remover membro?</AlertDialogTitle>
            <AlertDialogDescription>
              Remover <strong>{removeTarget?.full_name ?? removeTarget?.email}</strong> de{" "}
              <strong>{sheetCompany?.name}</strong>? Os dados do usuário não serão apagados.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removingMember}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={confirmRemoveMember}
              disabled={removingMember}
            >
              {removingMember ? "Removendo…" : "Remover"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ── Add student dialog ─────────────────────────────────────────────── */}
      <Dialog open={addStudentOpen} onOpenChange={(v) => { if (!v) setStudentToAdd(""); setAddStudentOpen(v); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Vincular aluno</DialogTitle>
            <DialogDescription>
              Vincular aluno à empresa <strong>{sheetCompany?.name}</strong>.
              Apenas o vínculo com a empresa é alterado — treinador e demais dados do aluno permanecem intactos.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="student-select">Aluno sem empresa *</Label>
            {unassignedLoading ? (
              <div className="flex items-center gap-2 py-3 text-muted-foreground text-sm">
                <Loader2 className="size-4 animate-spin" /> Carregando alunos disponíveis…
              </div>
            ) : (
              <Select value={studentToAdd} onValueChange={setStudentToAdd}>
                <SelectTrigger id="student-select">
                  <SelectValue placeholder="Selecione um aluno…" />
                </SelectTrigger>
                <SelectContent className="max-h-64">
                  {unassignedStudents.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      <span className="font-medium">{s.full_name}</span>
                      {s.email && (
                        <span className="ml-2 text-muted-foreground text-xs">{s.email}</span>
                      )}
                    </SelectItem>
                  ))}
                  {unassignedStudents.length === 0 && (
                    <div className="p-2 text-sm text-muted-foreground text-center">
                      Todos os alunos já estão vinculados a uma empresa.
                    </div>
                  )}
                </SelectContent>
              </Select>
            )}
            {!unassignedLoading && unassignedStudents.length === 0 && (
              <p className="text-xs text-muted-foreground">
                Se um aluno já está em outra empresa, desvinculá-lo primeiro antes de reassociar.
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setStudentToAdd(""); setAddStudentOpen(false); }}>
              Cancelar
            </Button>
            <Button onClick={submitAddStudent} disabled={addingStudent || !studentToAdd || unassignedLoading}>
              {addingStudent ? <Loader2 className="size-4 mr-2 animate-spin" /> : <UserPlus className="size-4 mr-2" />}
              {addingStudent ? "Vinculando…" : "Vincular"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Remove student confirmation ────────────────────────────────────── */}
      <AlertDialog open={!!removeStudentTarget} onOpenChange={(v) => !v && setRemoveStudentTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Desvincular aluno?</AlertDialogTitle>
            <AlertDialogDescription>
              Desvincular <strong>{removeStudentTarget?.full_name}</strong> de{" "}
              <strong>{sheetCompany?.name}</strong>?
              O cadastro e o treinador do aluno não serão alterados.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removingStudent}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={confirmRemoveStudent}
              disabled={removingStudent}
            >
              {removingStudent ? "Desvinculando…" : "Desvincular"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ── Vincular/transferir treinador ───────────────────────────────────── */}
      <Dialog open={transferOpen} onOpenChange={(v) => !transferring && setTransferOpen(v)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Vincular treinador</DialogTitle>
            <DialogDescription>
              Busque um treinador por nome ou e-mail para vincular (ou transferir) a{" "}
              <strong>{sheetCompany?.name}</strong>.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            {/* Busca/seleção de treinador */}
            <div className="space-y-1.5">
              <Label>Treinador</Label>
              <Popover open={coachPickerOpen} onOpenChange={setCoachPickerOpen}>
                <PopoverTrigger asChild>
                  <Button
                    variant="outline"
                    role="combobox"
                    aria-expanded={coachPickerOpen}
                    className="w-full justify-between font-normal"
                  >
                    <span className="truncate">
                      {selectedCoach
                        ? `${selectedCoach.fullName ?? selectedCoach.email} — ${selectedCoach.email}`
                        : transferCoachesLoading
                        ? "Carregando treinadores…"
                        : "Buscar treinador por nome ou e-mail…"}
                    </span>
                    <ChevronsUpDown className="size-4 opacity-60 shrink-0" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="start" className="w-[min(92vw,420px)] p-0">
                  <Command>
                    <CommandInput placeholder="Buscar treinador…" />
                    <CommandList>
                      <CommandEmpty>
                        {transferCoachesLoading ? "Carregando…" : "Nenhum treinador encontrado."}
                      </CommandEmpty>
                      <CommandGroup>
                        {transferCoaches.map((c) => (
                          <CommandItem
                            key={c.userId}
                            value={`${c.fullName ?? ""} ${c.email}`}
                            onSelect={() => void selectCoachForTransfer(c)}
                            className="cursor-pointer"
                          >
                            <Check
                              className={cn(
                                "mr-2 size-4",
                                selectedCoach?.userId === c.userId ? "opacity-100" : "opacity-0",
                              )}
                            />
                            <div className="min-w-0">
                              <p className="truncate text-sm">{c.fullName ?? "—"}</p>
                              <p className="truncate text-xs text-muted-foreground">
                                {c.email}
                                {c.currentCompanyName ? ` · atualmente em ${c.currentCompanyName}` : " · sem empresa"}
                              </p>
                            </div>
                          </CommandItem>
                        ))}
                      </CommandGroup>
                    </CommandList>
                  </Command>
                </PopoverContent>
              </Popover>
            </div>

            {selectedCoach && (
              <>
                <div className="grid grid-cols-2 gap-3 text-sm rounded-md border p-3">
                  <div>
                    <p className="text-muted-foreground text-xs uppercase tracking-wide mb-0.5">Empresa atual</p>
                    <p className="font-medium">{selectedCoach.currentCompanyName ?? "Nenhuma"}</p>
                  </div>
                  <div>
                    <p className="text-muted-foreground text-xs uppercase tracking-wide mb-0.5">Empresa de destino</p>
                    <p className="font-medium">{sheetCompany?.name}</p>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label>Papel na nova empresa</Label>
                  <Select value={transferRole} onValueChange={(v) => setTransferRole(v as CompanyRole)}>
                    <SelectTrigger><SelectValue placeholder="Selecione o papel…" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="owner">{ROLE_LABEL.owner}</SelectItem>
                      <SelectItem value="admin">{ROLE_LABEL.admin}</SelectItem>
                      <SelectItem value="coach">{ROLE_LABEL.coach}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label>Alunos a transferir junto</Label>
                    <span className="text-xs text-muted-foreground">
                      {selectedStudentIds.size} de {coachStudents.length} selecionado(s)
                    </span>
                  </div>
                  {coachStudentsLoading ? (
                    <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
                      <Loader2 className="size-4 animate-spin" /> Carregando alunos…
                    </div>
                  ) : coachStudents.length === 0 ? (
                    <p className="text-sm text-muted-foreground py-2">Este treinador não tem alunos vinculados.</p>
                  ) : (
                    <div className="max-h-48 overflow-y-auto rounded-md border divide-y">
                      {coachStudents.map((s) => (
                        <label key={s.id} className="flex items-center gap-2 px-3 py-2 text-sm cursor-pointer hover:bg-muted/40">
                          <Checkbox
                            checked={selectedStudentIds.has(s.id)}
                            onCheckedChange={() => toggleStudentForTransfer(s.id)}
                          />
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
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setTransferOpen(false)} disabled={transferring}>
              Cancelar
            </Button>
            <Button onClick={() => void submitTransfer()} disabled={transferring || !selectedCoach || !transferRole}>
              {transferring ? "Vinculando…" : "Confirmar vínculo"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
