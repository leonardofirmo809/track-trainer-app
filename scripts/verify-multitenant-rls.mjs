/**
 * Multi-tenant RLS verification script for 8020Pace.
 *
 * Creates two throwaway companies (A, B), one coach + one student per company,
 * one standalone runner, then signs in as each user with the real anon client
 * (so RLS actually applies, exactly like the browser) and asserts cross-tenant
 * isolation. Cleans up everything it created, even on failure.
 *
 * Requires (never hardcode these — read from env):
 *   SUPABASE_URL
 *   SUPABASE_SERVICE_ROLE_KEY   (setup/teardown only — never used for assertions)
 *   SUPABASE_PUBLISHABLE_KEY    (anon key — used for the actual RLS-scoped queries)
 *
 * This script uses the SERVICE ROLE key to create and delete real rows
 * (companies/users/students/tests/training_plans) wherever SUPABASE_URL
 * points to. NEVER run it against a production project. As a safety net it
 * refuses to run unless ALLOW_RLS_WRITE_TESTS=true is set AND SUPABASE_URL
 * does not look like a known production hostname — see the guard below.
 *
 * Run: ALLOW_RLS_WRITE_TESTS=true node scripts/verify-multitenant-rls.mjs
 */
import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const ANON_KEY = process.env.SUPABASE_PUBLISHABLE_KEY;

if (!SUPABASE_URL || !SERVICE_ROLE_KEY || !ANON_KEY) {
  console.error(
    "Missing env vars. Required: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_PUBLISHABLE_KEY",
  );
  process.exit(1);
}

// ── Safety guard: this script writes/deletes real rows with the service role
// key, bypassing RLS entirely for setup/teardown. Require an explicit opt-in
// so it can never run "by accident" just because envs happen to be exported
// in the shell (e.g. a leftover `SUPABASE_URL` from a prod deploy session).
if (process.env.ALLOW_RLS_WRITE_TESTS !== "true") {
  console.error(
    "Refusing to run: this script performs real writes/deletes with the " +
      "service role key (companies, users, students, tests, training_plans).\n" +
      "Set ALLOW_RLS_WRITE_TESTS=true explicitly to confirm SUPABASE_URL " +
      `points to a local/staging project you intend to test, not production.\n` +
      `Current SUPABASE_URL: ${SUPABASE_URL}`,
  );
  process.exit(1);
}

// Known 8020Pace production project ref (see supabase/config.toml).
// Refuse even with the opt-in flag set — this is a hard stop, not just a
// warning, to protect prod data.
const PRODUCTION_PROJECT_REF = "eyivvedcwecrgpuijoyy";
if (SUPABASE_URL.includes(PRODUCTION_PROJECT_REF)) {
  console.error(
    `Refusing to run: SUPABASE_URL points to the known PRODUCTION project ` +
      `(${PRODUCTION_PROJECT_REF}). This script must only run against a ` +
      "local or staging Supabase project.",
  );
  process.exit(1);
}

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const PASSWORD = "verify-rls-" + crypto.randomUUID();
const results = [];
const cleanup = { userIds: [], companyIds: [] };

function record(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
}

async function createUser(email) {
  // user_metadata.created_by_admin=true is required: handle_new_user() now
  // rejects any signup without a matching pending coach_invites row unless
  // this flag is set (self-service signup is invite-only). Without it, every
  // admin.auth.admin.createUser() call here fails with "Cadastro permitido
  // apenas por convite." (P0001), surfaced by GoTrue as a generic 500.
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { created_by_admin: true },
  });
  if (error) throw new Error(`createUser(${email}): ${error.message}`);
  cleanup.userIds.push(data.user.id);
  return data.user.id;
}

async function signIn(email) {
  const client = createClient(SUPABASE_URL, ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await client.auth.signInWithPassword({ email, password: PASSWORD });
  if (error) throw new Error(`signIn(${email}): ${error.message}`);
  return client;
}

async function main() {
  const stamp = Date.now();

  // ── Fixtures ──────────────────────────────────────────────────────────────
  const coachAId = await createUser(`qa-coach-a-${stamp}@example.invalid`);
  const coachBId = await createUser(`qa-coach-b-${stamp}@example.invalid`);
  const runner1Id = await createUser(`qa-runner-1-${stamp}@example.invalid`);
  const runner2Id = await createUser(`qa-runner-2-${stamp}@example.invalid`);
  const globalAdminId = await createUser(`qa-admin-${stamp}@example.invalid`);
  await admin.from("user_roles").insert({ user_id: globalAdminId, role: "admin" });

  // plan: "completo" here is arbitrary — this script tests multitenant RLS
  // isolation, not plan gating (that's verify-company-plan-rls.mjs). Created
  // through create_company_with_plan (not a raw insert) because, since the
  // Fase 1 audit-bypass hardening, companies_plan_write_guard rejects ANY
  // direct INSERT into companies with a plan set — even from the service
  // role — outside that RPC's authorized window. This is signed in as the
  // real admin session (not the service role) because the RPC checks
  // auth.uid() internally.
  const globalAdminSetupClient = await signIn(`qa-admin-${stamp}@example.invalid`);
  const { data: companyA, error: companyAErr } = await globalAdminSetupClient
    .rpc("create_company_with_plan", { _name: `QA Company A ${stamp}`, _slug: null, _plan: "completo", _billing_cycle: "annual" })
    .single();
  if (companyAErr) throw new Error(`seed companyA via RPC: ${companyAErr.message}`);
  const { data: companyB, error: companyBErr } = await globalAdminSetupClient
    .rpc("create_company_with_plan", { _name: `QA Company B ${stamp}`, _slug: null, _plan: "completo", _billing_cycle: "annual" })
    .single();
  if (companyBErr) throw new Error(`seed companyB via RPC: ${companyBErr.message}`);
  cleanup.companyIds.push(companyA.id, companyB.id);
  // Company A staff member with can_manage_students=true but no elevated role —
  // used to prove students INSERT is scoped to the membership's OWN company,
  // not "any active company the user has this flag in" (the tautology bug).
  const staffAId = await createUser(`qa-staff-a-${stamp}@example.invalid`);

  // Plain company members (no can_manage_students / can_manage_training) —
  // the exact case that used to leak the whole company roster.
  await admin.from("company_members").insert([
    { company_id: companyA.id, user_id: coachAId, role: "coach", can_manage_students: false, can_manage_training: false },
    { company_id: companyB.id, user_id: coachBId, role: "coach", can_manage_students: false, can_manage_training: false },
    { company_id: companyA.id, user_id: staffAId, role: "coach", can_manage_students: true, can_manage_training: false },
  ]);

  const { data: studentA } = await admin
    .from("students")
    .insert({ full_name: `Aluno QA A ${stamp}`, coach_id: coachAId, company_id: companyA.id })
    .select("id, coach_id")
    .single();
  const { data: studentB } = await admin
    .from("students")
    .insert({ full_name: `Aluno QA B ${stamp}`, coach_id: coachBId, company_id: companyB.id })
    .select("id, coach_id")
    .single();
  // Student in company A NOT linked to coachA (created by another coach/admin) —
  // proves a plain coach without can_manage_students doesn't see the whole roster.
  const { data: studentAUnlinked } = await admin
    .from("students")
    .insert({ full_name: `Aluno QA A (unlinked) ${stamp}`, coach_id: coachBId, company_id: companyA.id })
    .select("id")
    .single();

  await admin.from("user_roles").insert({ user_id: runner1Id, role: "runner" });
  await admin.from("user_roles").insert({ user_id: runner2Id, role: "runner" });
  const { data: runnerStudent1 } = await admin
    .from("students")
    .insert({ full_name: `Runner QA 1 ${stamp}`, user_id: runner1Id })
    .select("id")
    .single();
  const { data: runnerStudent2 } = await admin
    .from("students")
    .insert({ full_name: `Runner QA 2 ${stamp}`, user_id: runner2Id })
    .select("id")
    .single();

  // ── Assertions ────────────────────────────────────────────────────────────

  // 1. Coach A must not see Company B's student.
  {
    const client = await signIn(`qa-coach-a-${stamp}@example.invalid`);
    const { data } = await client.from("students").select("id, company_id");
    const ids = (data ?? []).map((s) => s.id);
    record(
      "Coach A não vê aluno da Empresa B",
      !ids.includes(studentB.id),
      `visible=${JSON.stringify(ids)}`,
    );
    record(
      "Coach A (sem can_manage_students) vê só o próprio aluno vinculado, não o roster inteiro da própria empresa",
      ids.includes(studentA.id) && !ids.includes(studentAUnlinked.id),
      `visible=${JSON.stringify(ids)}`,
    );
  }

  // 2. Coach B must not see Company A's students HE HAS NO RELATIONSHIP TO.
  //    studentAUnlinked is deliberately NOT part of this check: its coach_id
  //    is coachBId (see the fixture above — it exists to test coachA's
  //    restricted visibility in test 1, not coachB's), so "coach sees own
  //    students" (auth.uid() = coach_id) correctly and legitimately shows it
  //    to coachB regardless of its company_id. That's the RLS working as
  //    designed — coach_id ownership, not company membership, is what
  //    grants that particular row's visibility. studentA, by contrast, has
  //    coach_id=coachAId and no relationship to coachB at all, so it's the
  //    only real cross-tenant-leak check here.
  {
    const client = await signIn(`qa-coach-b-${stamp}@example.invalid`);
    const { data } = await client.from("students").select("id");
    const ids = (data ?? []).map((s) => s.id);
    record(
      "Coach B não vê aluno da Empresa A que não é seu (studentA, coach_id=coachA)",
      !ids.includes(studentA.id),
      `visible=${JSON.stringify(ids)}`,
    );
  }

  // 3. Runner 1 must not see runner 2's student data (and vice versa).
  {
    const client = await signIn(`qa-runner-1-${stamp}@example.invalid`);
    const { data } = await client.from("students").select("id");
    const ids = (data ?? []).map((s) => s.id);
    record(
      "Runner 1 não vê o aluno do Runner 2",
      ids.includes(runnerStudent1.id) && !ids.includes(runnerStudent2.id),
      `visible=${JSON.stringify(ids)}`,
    );
  }

  // 4. Global admin sees everything.
  {
    const client = await signIn(`qa-admin-${stamp}@example.invalid`);
    const { data } = await client.from("students").select("id");
    const ids = (data ?? []).map((s) => s.id);
    const expected = [studentA.id, studentB.id, studentAUnlinked.id, runnerStudent1.id, runnerStudent2.id];
    record(
      "Admin global vê alunos de todas as empresas",
      expected.every((id) => ids.includes(id)),
      `visible=${ids.length}/${expected.length} esperados`,
    );
  }

  // 5. training_plans / tests follow the same isolation (spot-check via coach A).
  {
    const { data: planA } = await admin
      .from("training_plans")
      .insert({ student_id: studentA.id, coach_id: coachAId, plan_type: "10km", status: "ativa", payload: {} })
      .select("id")
      .single();
    const { data: planB } = await admin
      .from("training_plans")
      .insert({ student_id: studentB.id, coach_id: coachBId, plan_type: "10km", status: "ativa", payload: {} })
      .select("id")
      .single();

    const client = await signIn(`qa-coach-a-${stamp}@example.invalid`);
    const { data } = await client.from("training_plans").select("id");
    const ids = (data ?? []).map((p) => p.id);
    record(
      "Coach A não vê training_plans da Empresa B",
      ids.includes(planA.id) && !ids.includes(planB.id),
      `visible=${JSON.stringify(ids)}`,
    );
  }

  // 6. Coach A tenta inserir teste falso em aluno da Empresa B (cross-tenant INSERT).
  {
    const client = await signIn(`qa-coach-a-${stamp}@example.invalid`);
    const { error } = await client
      .from("tests")
      .insert({ student_id: studentB.id, coach_id: coachAId, test_type: "3km", test_date: "2026-01-01" });
    record(
      "Coach A NÃO consegue inserir teste falso em aluno da Empresa B",
      !!error,
      error ? `bloqueado (${error.code ?? error.message})` : "INSERIU SEM ERRO — RLS QUEBRADA",
    );
  }

  // 7. Coach A tenta inserir training_plan falso em aluno da Empresa B (cross-tenant INSERT).
  {
    const client = await signIn(`qa-coach-a-${stamp}@example.invalid`);
    const { error } = await client
      .from("training_plans")
      .insert({ student_id: studentB.id, coach_id: coachAId, plan_type: "10km", status: "ativa", payload: {} });
    record(
      "Coach A NÃO consegue inserir training_plan falso em aluno da Empresa B",
      !!error,
      error ? `bloqueado (${error.code ?? error.message})` : "INSERIU SEM ERRO — RLS QUEBRADA",
    );
  }

  // 8. Sanity: Coach A consegue inserir teste no próprio aluno (fluxo legítimo preservado).
  {
    const client = await signIn(`qa-coach-a-${stamp}@example.invalid`);
    const { error } = await client
      .from("tests")
      .insert({ student_id: studentA.id, coach_id: coachAId, test_type: "3km", test_date: "2026-01-01" });
    record(
      "Coach A consegue inserir teste no próprio aluno (fluxo legítimo preservado)",
      !error,
      error ? `error=${error.message}` : "ok",
    );
  }

  // 9. Coach A tenta mover o próprio aluno para a Empresa B (cross-tenant UPDATE).
  {
    const client = await signIn(`qa-coach-a-${stamp}@example.invalid`);
    const { error } = await client.from("students").update({ company_id: companyB.id }).eq("id", studentA.id);
    record(
      "Coach A NÃO consegue mover o próprio aluno para a Empresa B",
      !!error,
      error ? `bloqueado (${error.code ?? error.message})` : "ATUALIZOU SEM ERRO — RLS QUEBRADA",
    );
  }

  // 10. Coach A tenta reatribuir user_id do próprio aluno (sequestro de vínculo com corredor).
  {
    const client = await signIn(`qa-coach-a-${stamp}@example.invalid`);
    const { error } = await client.from("students").update({ user_id: runner2Id }).eq("id", studentA.id);
    record(
      "Coach A NÃO consegue reatribuir user_id do próprio aluno",
      !!error,
      error ? `bloqueado (${error.code ?? error.message})` : "ATUALIZOU SEM ERRO — RLS QUEBRADA",
    );
  }

  // 11. [Decisão de produto em aberto — NÃO é um bug de RLS, ver análise
  //     completa no relatório] A policy "coach updates own students"
  //     (20260709120000_harden_write_rls_for_training_data.sql) exige, no
  //     WITH CHECK, has_role(admin) OU company_members com role IN
  //     ('owner','admin') OU can_manage_students=true sempre que o aluno
  //     tiver company_id — mesmo que o ator já seja o coach_id original do
  //     aluno e não esteja tentando alterar company_id nem user_id. Isso
  //     acontece porque uma policy de UPDATE não tem acesso ao valor ANTIGO
  //     da coluna dentro do WITH CHECK (só ao valor resultante da linha), então
  //     não existe forma de expressar em RLS "bloqueie só a REATRIBUIÇÃO de
  //     company_id" sem também exigir essa mesma permissão elevada para
  //     QUALQUER UPDATE em um aluno com company_id — incluindo editar um
  //     campo comum como full_name. Resultado real e verificado: coachA
  //     (membro comum da empresa, can_manage_students=false) NÃO consegue
  //     editar nem o full_name do PRÓPRIO aluno assim que ele pertence a uma
  //     empresa. Este teste documenta esse comportamento atual — não foi
  //     alterado para "passar", porque alterar a policy para permitir isso
  //     exigiria uma decisão de produto (ver relatório) que este teste não
  //     pode tomar sozinho. A cobertura do "fluxo legítimo continua
  //     funcionando" foi movida para o teste 14b, usando staffA (que tem
  //     can_manage_students=true e portanto já satisfaz a policy hoje).
  {
    const client = await signIn(`qa-coach-a-${stamp}@example.invalid`);
    const { error } = await client
      .from("students")
      .update({ full_name: `Aluno QA A ${stamp} (editado)` })
      .eq("id", studentA.id);
    record(
      "[decisão de produto pendente] Coach A (sem can_manage_students) NÃO consegue editar campo comum do próprio aluno com company_id",
      !!error,
      error
        ? `bloqueado (${error.code ?? error.message}) — comportamento atual e verificado da policy hardenizada`
        : "ATUALIZOU SEM ERRO — o comportamento da policy mudou, revisar este teste",
    );
  }

  // 12. Coach A (plain member, sem can_manage_students) tenta inserir aluno
  //     com company_id da Empresa B — cross-tenant INSERT em students.
  {
    const client = await signIn(`qa-coach-a-${stamp}@example.invalid`);
    const { error } = await client
      .from("students")
      .insert({ full_name: `Fake Student ${stamp}`, coach_id: coachAId, company_id: companyB.id });
    record(
      "Coach A NÃO consegue inserir aluno com company_id da Empresa B",
      !!error,
      error ? `bloqueado (${error.code ?? error.message})` : "INSERIU SEM ERRO — RLS QUEBRADA",
    );
  }

  // 13. Staff A (can_manage_students=true só na Empresa A) tenta inserir aluno
  //     com company_id da Empresa B. Isto é exatamente o cenário da tautologia:
  //     antes da correção, o EXISTS só confirmava "é can_manage_students de
  //     ALGUMA empresa ativa" (a própria Empresa A), sem checar que era a
  //     MESMA empresa do company_id sendo gravado (Empresa B) — então isto
  //     passava indevidamente. Agora deve ser bloqueado.
  {
    const client = await signIn(`qa-staff-a-${stamp}@example.invalid`);
    const { error } = await client
      .from("students")
      .insert({ full_name: `Fake Student via staff ${stamp}`, coach_id: staffAId, company_id: companyB.id });
    record(
      "Staff A (can_manage_students só na Empresa A) NÃO consegue inserir aluno com company_id da Empresa B",
      !!error,
      error ? `bloqueado (${error.code ?? error.message})` : "INSERIU SEM ERRO — RLS QUEBRADA (tautologia)",
    );
  }

  // 14. Sanity: Staff A insere aluno com company_id da PRÓPRIA Empresa A — permitido.
  let legitStaffStudentId = null;
  {
    const client = await signIn(`qa-staff-a-${stamp}@example.invalid`);
    const { data, error } = await client
      .from("students")
      .insert({ full_name: `Aluno legítimo via staff ${stamp}`, coach_id: staffAId, company_id: companyA.id })
      .select("id")
      .single();
    record(
      "Staff A consegue inserir aluno na própria Empresa A (fluxo legítimo preservado)",
      !error && !!data,
      error ? `error=${error.message}` : "ok",
    );
    legitStaffStudentId = data?.id ?? null;
  }

  // 14b. Sanity: Staff A (can_manage_students=true na Empresa A) consegue
  //      editar um campo comum (full_name) do próprio aluno que acabou de
  //      criar — confirma que o "fluxo legítimo" de edição continua
  //      funcionando para quem TEM a permissão que a policy hardenizada
  //      exige (ver teste 11), mesmo que um coach comum sem
  //      can_manage_students não tenha.
  if (legitStaffStudentId) {
    const client = await signIn(`qa-staff-a-${stamp}@example.invalid`);
    const { error } = await client
      .from("students")
      .update({ full_name: `Aluno legítimo via staff ${stamp} (editado)` })
      .eq("id", legitStaffStudentId);
    record(
      "Staff A (can_manage_students) consegue editar campo comum do próprio aluno (fluxo legítimo preservado)",
      !error,
      error ? `error=${error.message}` : "ok",
    );
  }

  // 15. Coach A tenta inserir aluno já vinculando user_id a uma conta arbitrária.
  //     Usa globalAdminId (não runner1Id/runner2Id) de propósito: esses dois já
  //     têm uma linha em students via students_user_id_unique, então um insert
  //     duplicado seria bloqueado pela constraint mesmo com RLS quebrada,
  //     mascarando o resultado do teste. globalAdminId nunca tem student
  //     associado, então isto isola exclusivamente o comportamento da RLS.
  {
    const client = await signIn(`qa-coach-a-${stamp}@example.invalid`);
    const { error } = await client
      .from("students")
      .insert({ full_name: `Fake Student user_id ${stamp}`, coach_id: coachAId, user_id: globalAdminId });
    record(
      "Coach A NÃO consegue inserir aluno com user_id arbitrário",
      !!error,
      error ? `bloqueado (${error.code ?? error.message})` : "INSERIU SEM ERRO — RLS QUEBRADA",
    );
  }

  // ── 16-26: runner UPDATE/DELETE só em training_plans/tests de autoatendimento
  //    (coach_id IS NULL), nunca em registro criado pelo treinador. Fixado em
  //    20260709130000_restrict_runner_write_to_self_service_training_data.sql.
  const { data: coachPlanForRunner1 } = await admin
    .from("training_plans")
    .insert({ student_id: runnerStudent1.id, coach_id: coachAId, plan_type: "10km", status: "ativa", payload: {} })
    .select("id")
    .single();
  const { data: coachTestForRunner1 } = await admin
    .from("tests")
    .insert({ student_id: runnerStudent1.id, coach_id: coachAId, test_type: "3km", test_date: "2026-01-01" })
    .select("id")
    .single();

  // 16. Runner 1 tenta UPDATE em training_plan criado pelo treinador (coach_id
  //     preenchido). A policy usa USING, então a linha simplesmente não é
  //     "vista" pelo UPDATE — não gera erro, só afeta 0 linhas. Confirmamos
  //     isso via .select() (array vazio) e reconferindo com o client admin
  //     que o valor original não mudou.
  {
    const client = await signIn(`qa-runner-1-${stamp}@example.invalid`);
    const { data, error } = await client
      .from("training_plans")
      .update({ status: "concluida" })
      .eq("id", coachPlanForRunner1.id)
      .select("id");
    const { data: after } = await admin
      .from("training_plans").select("status").eq("id", coachPlanForRunner1.id).single();
    record(
      "Runner 1 NÃO consegue atualizar training_plan criado pelo treinador (coach_id preenchido)",
      !error && (data?.length ?? 0) === 0 && after?.status === "ativa",
      error ? `error inesperado=${error.message}` : `rows_affected=${data?.length ?? 0}, status_final=${after?.status}`,
    );
  }

  // 17. Runner 1 tenta DELETE em training_plan criado pelo treinador.
  {
    const client = await signIn(`qa-runner-1-${stamp}@example.invalid`);
    const { data, error } = await client
      .from("training_plans")
      .delete()
      .eq("id", coachPlanForRunner1.id)
      .select("id");
    const { data: stillThere } = await admin
      .from("training_plans").select("id").eq("id", coachPlanForRunner1.id).maybeSingle();
    record(
      "Runner 1 NÃO consegue deletar training_plan criado pelo treinador (coach_id preenchido)",
      !error && (data?.length ?? 0) === 0 && !!stillThere,
      error ? `error inesperado=${error.message}` : `rows_affected=${data?.length ?? 0}, ainda_existe=${!!stillThere}`,
    );
  }

  // 18. Runner 1 tenta UPDATE em test criado pelo treinador (coach_id preenchido).
  {
    const client = await signIn(`qa-runner-1-${stamp}@example.invalid`);
    const { data, error } = await client
      .from("tests")
      .update({ pace_seconds_per_km: 200 })
      .eq("id", coachTestForRunner1.id)
      .select("id");
    const { data: after } = await admin
      .from("tests").select("pace_seconds_per_km").eq("id", coachTestForRunner1.id).single();
    record(
      "Runner 1 NÃO consegue atualizar test criado pelo treinador (coach_id preenchido)",
      !error && (data?.length ?? 0) === 0 && after?.pace_seconds_per_km !== 200,
      error ? `error inesperado=${error.message}` : `rows_affected=${data?.length ?? 0}, pace_final=${after?.pace_seconds_per_km}`,
    );
  }

  // 19. Runner 1 tenta DELETE em test criado pelo treinador.
  {
    const client = await signIn(`qa-runner-1-${stamp}@example.invalid`);
    const { data, error } = await client
      .from("tests")
      .delete()
      .eq("id", coachTestForRunner1.id)
      .select("id");
    const { data: stillThere } = await admin
      .from("tests").select("id").eq("id", coachTestForRunner1.id).maybeSingle();
    record(
      "Runner 1 NÃO consegue deletar test criado pelo treinador (coach_id preenchido)",
      !error && (data?.length ?? 0) === 0 && !!stillThere,
      error ? `error inesperado=${error.message}` : `rows_affected=${data?.length ?? 0}, ainda_existe=${!!stillThere}`,
    );
  }

  // 20. Sanity: Runner 1 consegue UPDATE no próprio plano de autoatendimento
  //     (coach_id IS NULL) — fluxo legítimo preservado.
  const { data: selfPlanForRunner1 } = await admin
    .from("training_plans")
    .insert({ student_id: runnerStudent1.id, coach_id: null, plan_type: "5km", status: "ativa", payload: {} })
    .select("id")
    .single();
  {
    const client = await signIn(`qa-runner-1-${stamp}@example.invalid`);
    const { error } = await client
      .from("training_plans")
      .update({ status: "concluida" })
      .eq("id", selfPlanForRunner1.id);
    record(
      "Runner 1 consegue atualizar o próprio plano de autoatendimento (coach_id IS NULL) — fluxo legítimo preservado",
      !error,
      error ? `error=${error.message}` : "ok",
    );
  }

  // 21. Sanity: Runner 1 consegue DELETE no próprio plano de autoatendimento.
  {
    const client = await signIn(`qa-runner-1-${stamp}@example.invalid`);
    const { error } = await client
      .from("training_plans")
      .delete()
      .eq("id", selfPlanForRunner1.id);
    record(
      "Runner 1 consegue deletar o próprio plano de autoatendimento (coach_id IS NULL) — fluxo legítimo preservado",
      !error,
      error ? `error=${error.message}` : "ok",
    );
  }

  // 22. Sanity: Runner 1 consegue UPDATE no próprio test de autoatendimento.
  const { data: selfTestForRunner1 } = await admin
    .from("tests")
    .insert({ student_id: runnerStudent1.id, coach_id: null, test_type: "3km", test_date: "2026-01-03" })
    .select("id")
    .single();
  {
    const client = await signIn(`qa-runner-1-${stamp}@example.invalid`);
    const { error } = await client
      .from("tests")
      .update({ pace_seconds_per_km: 210 })
      .eq("id", selfTestForRunner1.id);
    record(
      "Runner 1 consegue atualizar o próprio test de autoatendimento (coach_id IS NULL) — fluxo legítimo preservado",
      !error,
      error ? `error=${error.message}` : "ok",
    );
  }

  // 23. Sanity: Runner 1 consegue DELETE no próprio test de autoatendimento.
  {
    const client = await signIn(`qa-runner-1-${stamp}@example.invalid`);
    const { error } = await client
      .from("tests")
      .delete()
      .eq("id", selfTestForRunner1.id);
    record(
      "Runner 1 consegue deletar o próprio test de autoatendimento (coach_id IS NULL) — fluxo legítimo preservado",
      !error,
      error ? `error=${error.message}` : "ok",
    );
  }

  // 24. Runner 1 tenta, no próprio UPDATE, preencher coach_id do plano de
  //     autoatendimento (disfarçar/desvincular do treinador). A linha É
  //     visível via USING (coach_id ainda NULL antes do update), então isto
  //     gera um erro real de WITH CHECK, não um "0 linhas afetadas".
  {
    const { data: guardPlan } = await admin
      .from("training_plans")
      .insert({ student_id: runnerStudent1.id, coach_id: null, plan_type: "21km", status: "ativa", payload: {} })
      .select("id")
      .single();
    const client = await signIn(`qa-runner-1-${stamp}@example.invalid`);
    const { error } = await client
      .from("training_plans")
      .update({ coach_id: coachAId })
      .eq("id", guardPlan.id);
    record(
      "Runner 1 NÃO consegue preencher coach_id do próprio plano via UPDATE (WITH CHECK)",
      !!error,
      error ? `bloqueado (${error.code ?? error.message})` : "ATUALIZOU SEM ERRO — RLS QUEBRADA",
    );
  }

  // 25. Mesma checagem para tests: runner não pode preencher coach_id do
  //     próprio test de autoatendimento via UPDATE.
  {
    const { data: guardTest } = await admin
      .from("tests")
      .insert({ student_id: runnerStudent1.id, coach_id: null, test_type: "5km", test_date: "2026-01-04" })
      .select("id")
      .single();
    const client = await signIn(`qa-runner-1-${stamp}@example.invalid`);
    const { error } = await client
      .from("tests")
      .update({ coach_id: coachAId })
      .eq("id", guardTest.id);
    record(
      "Runner 1 NÃO consegue preencher coach_id do próprio test via UPDATE (WITH CHECK)",
      !!error,
      error ? `bloqueado (${error.code ?? error.message})` : "ATUALIZOU SEM ERRO — RLS QUEBRADA",
    );
  }

  // 26. Runner 1 tenta mover o próprio plano de autoatendimento para o
  //     student_id do Runner 2 (sequestro via reatribuição de student_id) —
  //     bloqueado pelo WITH CHECK, que reavalia o EXISTS sobre a linha NOVA.
  {
    const { data: moveGuardPlan } = await admin
      .from("training_plans")
      .insert({ student_id: runnerStudent1.id, coach_id: null, plan_type: "42km", status: "ativa", payload: {} })
      .select("id")
      .single();
    const client = await signIn(`qa-runner-1-${stamp}@example.invalid`);
    const { error } = await client
      .from("training_plans")
      .update({ student_id: runnerStudent2.id })
      .eq("id", moveGuardPlan.id);
    record(
      "Runner 1 NÃO consegue mover o próprio plano de autoatendimento para o aluno do Runner 2 (student_id)",
      !!error,
      error ? `bloqueado (${error.code ?? error.message})` : "ATUALIZOU SEM ERRO — RLS QUEBRADA",
    );
  }
}

async function teardown() {
  // .catch() directly chained after .eq() isn't supported by the installed
  // supabase-js version's query-builder thenable — wrap in try/catch instead
  // (mechanical fix only, no change to what gets cleaned up).
  for (const id of cleanup.userIds) {
    try {
      await admin.auth.admin.deleteUser(id);
    } catch {
      /* best-effort cleanup */
    }
  }
  for (const id of cleanup.companyIds) {
    // students/training_plans/tests referencing this company are cleaned up
    // via ON DELETE CASCADE / SET NULL where applicable; delete leftovers explicitly.
    try {
      await admin.from("students").delete().eq("company_id", id);
    } catch {
      /* best-effort cleanup */
    }
    try {
      await admin.from("companies").delete().eq("id", id);
    } catch {
      /* best-effort cleanup */
    }
  }
}

try {
  await main();
} catch (err) {
  console.error("ERROR:", err.message);
  process.exitCode = 1;
} finally {
  await teardown();
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
if (failed.length > 0) process.exitCode = 1;
