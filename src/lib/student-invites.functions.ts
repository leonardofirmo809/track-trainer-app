import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { ageGroup, todayInBrazil } from "@/lib/age";
import { isCompanyAccessActive } from "@/lib/company-access";
import { hashInviteToken, newInviteToken } from "@/lib/invite-token.server";

// student_invites ainda não está nos tipos gerados do Supabase.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabaseAdmin as any;

const PROBLEM: Record<string, string> = {
  not_found: "Aluno não encontrado.",
  has_login: "Este aluno já tem acesso ao app.",
  no_email: "Cadastre o e-mail do aluno em Editar antes de convidar.",
  staff_account:
    "O e-mail da ficha é de um treinador ou administrador. Troque pelo e-mail do próprio aluno.",
  has_own_record:
    "Este e-mail já tem uma conta de corredor com planilha própria. Fale com o suporte para unir as duas.",
  invalid: "Este convite não vale mais. Se você já criou sua senha, é só entrar.",
  other_email: "Esta conta não é a do e-mail convidado.",
};

/**
 * Quem pode convidar: admin; na assessoria do aluno, quem gerencia alunos ou é o
 * treinador dele; fora de assessoria, só o treinador dele. `join` é a assessoria
 * em que o aluno entra ao ser convidado, quando ainda está fora de uma.
 */
async function getInviteContext(studentId: string, userId: string) {
  const [student, member, isAdmin] = await Promise.all([
    supabaseAdmin
      .from("students")
      .select("id, user_id, coach_id, company_id, email, birth_date")
      .eq("id", studentId)
      .maybeSingle(),
    supabaseAdmin
      .from("company_members")
      .select("company_id, role, can_manage_students, companies(name, status, expires_at)")
      .eq("user_id", userId)
      .maybeSingle(),
    supabaseAdmin.rpc("has_role", { _user_id: userId, _role: "admin" }),
  ]);
  if (student.error || member.error || isAdmin.error)
    throw new Response("Erro ao carregar o aluno.", { status: 500 });
  const s = student.data;
  if (!s) throw new Response(PROBLEM.not_found, { status: 404 });

  const m = member.data;
  const company = m?.companies;
  const active =
    !!company && isCompanyAccessActive({ status: company.status, expiresAt: company.expires_at });
  const manages = !!m && (m.role === "owner" || m.role === "admin" || m.can_manage_students);
  const isCoach = s.coach_id === userId;
  const allowed =
    isAdmin.data === true ||
    (s.company_id ? active && m?.company_id === s.company_id && (manages || isCoach) : isCoach);
  if (!allowed)
    throw new Response("Você não tem permissão para convidar este aluno.", { status: 403 });
  return {
    student: s,
    join:
      !s.company_id && isCoach && active && manages
        ? { id: m.company_id, name: company.name }
        : null,
  };
}

const studentInput = z.object({ studentId: z.string().uuid() });

/** Situação do acesso do aluno ao app, para a ficha. */
export const getStudentAccess = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => studentInput.parse(input))
  .handler(async ({ data, context }) => {
    const { student, join } = await getInviteContext(data.studentId, context.userId);
    return {
      hasLogin: !!student.user_id,
      email: student.email,
      inCompany: !!student.company_id,
      joinCompany: join?.name ?? null,
    };
  });

/** Gera o link. Só esta resposta contém o token. */
export const createStudentInvite = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => studentInput.parse(input))
  .handler(async ({ data, context }) => {
    const { student, join } = await getInviteContext(data.studentId, context.userId);
    if (!student.company_id && !join)
      throw new Response("O aluno precisa estar em uma assessoria ativa para usar o app.", {
        status: 400,
      });
    if (ageGroup(student.birth_date, todayInBrazil()) === "minor")
      throw new Response(
        "O acesso ao app é só para maiores de 18 anos. Você continua cuidando da planilha deste aluno por aqui.",
        { status: 400 },
      );
    const token = newInviteToken();
    const { data: result, error } = await db.rpc("create_student_invite", {
      _student: student.id,
      _token_hash: await hashInviteToken(token),
      _by: context.userId,
    });
    if (error) throw new Response("Não foi possível gerar o convite.", { status: 500 });
    if (result !== "ok")
      throw new Response(PROBLEM[result] ?? "Convite recusado.", { status: 400 });
    if (join) {
      const { error: joinError } = await supabaseAdmin
        .from("students")
        .update({ company_id: join.id })
        .eq("id", student.id)
        .is("company_id", null);
      if (joinError) throw new Response("Não foi possível gerar o convite.", { status: 500 });
    }
    return { token };
  });

// ── Lado do aluno ─────────────────────────────────────────────────────────────

const tokenSchema = z.string().min(20).max(100);

async function findInvite(token: string) {
  const { data, error } = await db
    .rpc("get_student_invite", { _token_hash: await hashInviteToken(token) })
    .maybeSingle();
  if (error) throw new Response("Erro ao validar o convite.", { status: 500 });
  if (!data) throw new Response(PROBLEM.invalid, { status: 404 });
  return data as { email: string; full_name: string; company_name: string | null };
}

async function acceptInvite(token: string, userId: string): Promise<string> {
  const { data, error } = await db.rpc("accept_student_invite", {
    _token_hash: await hashInviteToken(token),
    _user: userId,
  });
  if (error) throw new Response("Não foi possível ativar o acesso.", { status: 500 });
  return data as string;
}

// POST: o token não vai para a URL nem para os registros de acesso.
export const getStudentInvite = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => z.object({ token: tokenSchema }).parse(input))
  .handler(async ({ data }) => {
    const invite = await findInvite(data.token);
    return { email: invite.email, fullName: invite.full_name, companyName: invite.company_name };
  });

/** Cria a conta com a senha escolhida e já liga à ficha. */
export const activateStudentInvite = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z.object({ token: tokenSchema, password: z.string().min(8).max(72) }).parse(input),
  )
  .handler(async ({ data }) => {
    const invite = await findInvite(data.token);
    const { data: created, error } = await supabaseAdmin.auth.admin.createUser({
      email: invite.email,
      password: data.password,
      // O treinador informou este e-mail e entregou o link, como no convite de treinador.
      email_confirm: true,
      user_metadata: { signup_type: "runner", full_name: invite.full_name },
    });
    if (error?.code === "email_exists") return { result: "account_exists" as const };
    if (error || !created?.user)
      throw new Response(
        error?.code === "weak_password"
          ? "Escolha uma senha mais forte."
          : "Não foi possível criar a conta.",
        { status: 400 },
      );

    let result = "error";
    try {
      result = await acceptInvite(data.token, created.user.id);
    } finally {
      // Sem ficha, a conta recém-criada só atrapalharia uma nova tentativa.
      if (result !== "ok") await supabaseAdmin.auth.admin.deleteUser(created.user.id);
    }
    if (result !== "ok")
      throw new Response(PROBLEM[result] ?? "Convite recusado.", { status: 400 });
    return { result: "created" as const };
  });

/** Para quem já tinha conta com o e-mail convidado: entra e então liga à ficha. */
export const linkStudentInvite = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ token: tokenSchema }).parse(input))
  .handler(async ({ data, context }) => {
    const result = await acceptInvite(data.token, context.userId);
    if (result !== "ok")
      throw new Response(PROBLEM[result] ?? "Convite recusado.", { status: 400 });
    return { ok: true as const };
  });
