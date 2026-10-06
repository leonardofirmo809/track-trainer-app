/**
 * Verification for "Administração → Empresas": vínculo/transferência de
 * treinadores entre empresas (transfer_coach_to_company RPC + the company
 * search data shape). Creates throwaway users/companies/students, exercises
 * the RPC through the REAL anon client for every non-admin actor (so RLS and
 * the RPC's own checks actually apply), and cleans up everything it
 * created, even on failure. Mirrors the safety guards and structure of
 * verify-company-plan-rls.mjs / verify-multitenant-rls.mjs.
 *
 * Requires (never hardcode these — read from env):
 *   SUPABASE_URL                (must be http://127.0.0.1:* or http://localhost:*)
 *   SUPABASE_SERVICE_ROLE_KEY   (setup/teardown only — never used for assertions)
 *   SUPABASE_PUBLISHABLE_KEY    (anon key — used for the actual RLS/RPC-scoped calls)
 *
 * Run (PowerShell, against `npx supabase status`'s local API_URL):
 *   $env:SUPABASE_URL="http://127.0.0.1:54321"
 *   $env:SUPABASE_SERVICE_ROLE_KEY="<local service_role key>"
 *   $env:SUPABASE_PUBLISHABLE_KEY="<local publishable/anon key>"
 *   $env:ALLOW_RLS_WRITE_TESTS="true"
 *   node scripts/verify-coach-transfer-rls.mjs
 */
import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const ANON_KEY = process.env.SUPABASE_PUBLISHABLE_KEY;

if (!SUPABASE_URL || !SERVICE_ROLE_KEY || !ANON_KEY) {
  console.error("Missing env vars. Required: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_PUBLISHABLE_KEY");
  process.exit(1);
}
if (process.env.ALLOW_RLS_WRITE_TESTS !== "true") {
  console.error(
    "Refusing to run: this script performs real writes/deletes with the service role key.\n" +
      "Set ALLOW_RLS_WRITE_TESTS=true explicitly to confirm SUPABASE_URL points to a local Supabase project.\n" +
      `Current SUPABASE_URL: ${SUPABASE_URL}`,
  );
  process.exit(1);
}
let parsedUrl;
try {
  parsedUrl = new URL(SUPABASE_URL);
} catch {
  console.error(`Refusing to run: SUPABASE_URL is not a valid URL (${SUPABASE_URL}).`);
  process.exit(1);
}
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
if (!LOCAL_HOSTS.has(parsedUrl.hostname)) {
  console.error(`Refusing to run: SUPABASE_URL host is "${parsedUrl.hostname}", not localhost/127.0.0.1.`);
  process.exit(1);
}

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const PASSWORD = "verify-transfer-" + crypto.randomUUID();
const results = [];
const cleanup = { userIds: [], companyIds: [], studentIds: [] };

function record(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
}

async function createUser(email, fullName) {
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { created_by_admin: true, ...(fullName ? { full_name: fullName } : {}) },
  });
  if (error) throw new Error(`createUser(${email}): ${error.message}`);
  cleanup.userIds.push(data.user.id);
  return data.user.id;
}

async function createRunnerUser(email, fullName) {
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { signup_type: "runner", full_name: fullName },
  });
  if (error) throw new Error(`createRunnerUser(${email}): ${error.message}`);
  cleanup.userIds.push(data.user.id);
  return data.user.id;
}

async function signIn(email) {
  const client = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await client.auth.signInWithPassword({ email, password: PASSWORD });
  if (error) throw new Error(`signIn(${email}): ${error.message}`);
  return client;
}

async function seedStudent(fullName, coachId, companyId) {
  const { data, error } = await admin
    .from("students")
    .insert({ full_name: fullName, coach_id: coachId, company_id: companyId })
    .select("id")
    .single();
  if (error) throw new Error(`seedStudent(${fullName}): ${error.message}`);
  cleanup.studentIds.push(data.id);
  return data.id;
}

// Simula o que completeRunnerOnboarding (runner.functions.ts) faz: cria o
// cadastro PRÓPRIO do corredor em students (coach_id NULL, user_id = o
// próprio usuário).
async function seedRunnerStudent(runnerUserId, fullName, companyId = null) {
  const { data, error } = await admin
    .from("students")
    .insert({ full_name: fullName, coach_id: null, user_id: runnerUserId, company_id: companyId })
    .select("id")
    .single();
  if (error) throw new Error(`seedRunnerStudent(${fullName}): ${error.message}`);
  cleanup.studentIds.push(data.id);
  return data.id;
}

async function main() {
  const stamp = Date.now();

  // ── Fixtures ────────────────────────────────────────────────────────────
  const globalAdminId = await createUser(`qa-transfer-admin-${stamp}@example.invalid`, `QA Transfer Admin ${stamp}`);
  await admin.from("user_roles").insert({ user_id: globalAdminId, role: "admin" });
  const adminClient = await signIn(`qa-transfer-admin-${stamp}@example.invalid`);

  const { data: companyA, error: aErr } = await adminClient
    .rpc("create_company_with_plan", { _name: `QA Transfer Empresa A ${stamp}`, _slug: null, _plan: "basico", _billing_cycle: "annual" })
    .single();
  if (aErr) throw new Error(`seed companyA: ${aErr.message}`);
  cleanup.companyIds.push(companyA.id);

  const { data: companyB, error: bErr } = await adminClient
    .rpc("create_company_with_plan", { _name: `QA Transfer Empresa B ${stamp}`, _slug: null, _plan: "completo", _billing_cycle: "annual" })
    .single();
  if (bErr) throw new Error(`seed companyB: ${bErr.message}`);
  cleanup.companyIds.push(companyB.id);

  // companyB já tem um owner antes de qualquer transferência — usado para
  // provar "uma empresa pode ter vários owners".
  const companyBExistingOwnerId = await createUser(`qa-transfer-bowner-${stamp}@example.invalid`, `QA Transfer B Owner ${stamp}`);
  await admin.from("company_members").insert({
    company_id: companyB.id, user_id: companyBExistingOwnerId, role: "owner",
    can_manage_students: true, can_manage_training: true,
  });

  // ── 1. Não-admin não pode chamar transfer_coach_to_company ────────────────
  const targetForIllicitCallId = await createUser(`qa-transfer-illicit-target-${stamp}@example.invalid`, `QA Transfer Illicit Target ${stamp}`);
  {
    const companyOwnerId = await createUser(`qa-transfer-companyowner-${stamp}@example.invalid`, `QA Transfer Company Owner ${stamp}`);
    await admin.from("company_members").insert({
      company_id: companyA.id, user_id: companyOwnerId, role: "owner", can_manage_students: true, can_manage_training: true,
    });
    const companyAdminId = await createUser(`qa-transfer-companyadmin-${stamp}@example.invalid`, `QA Transfer Company Admin ${stamp}`);
    await admin.from("company_members").insert({
      company_id: companyA.id, user_id: companyAdminId, role: "admin", can_manage_students: true, can_manage_training: true,
    });

    const ownerClient = await signIn(`qa-transfer-companyowner-${stamp}@example.invalid`);
    const { error: ownerErr } = await ownerClient.rpc("transfer_coach_to_company", {
      _coach_user_id: targetForIllicitCallId, _target_company_id: companyA.id, _role: "coach", _student_ids: [],
    });
    record(
      "Owner de empresa (não admin global) NÃO consegue chamar transfer_coach_to_company",
      !!ownerErr,
      ownerErr ? `bloqueado (${ownerErr.message})` : "OWNER TRANSFERIU TREINADOR — falha de segurança crítica",
    );

    const companyAdminClient = await signIn(`qa-transfer-companyadmin-${stamp}@example.invalid`);
    const { error: cAdminErr } = await companyAdminClient.rpc("transfer_coach_to_company", {
      _coach_user_id: targetForIllicitCallId, _target_company_id: companyA.id, _role: "coach", _student_ids: [],
    });
    record(
      "Admin de empresa (não admin global) NÃO consegue chamar transfer_coach_to_company",
      !!cAdminErr,
      cAdminErr ? `bloqueado (${cAdminErr.message})` : "ADMIN DE EMPRESA TRANSFERIU TREINADOR — falha de segurança crítica",
    );
  }

  // ── 2. Corredor não pode ser transferido como treinador ───────────────────
  {
    const runnerId = await createRunnerUser(`qa-transfer-runner-${stamp}@example.invalid`, `QA Transfer Runner ${stamp}`);
    const { error } = await adminClient.rpc("transfer_coach_to_company", {
      _coach_user_id: runnerId, _target_company_id: companyB.id, _role: "coach", _student_ids: [],
    });
    record(
      "Corredor NÃO pode ser transferido como treinador",
      !!error,
      error ? `bloqueado (${error.message})` : "CORREDOR FOI TRANSFERIDO COMO TREINADOR — falha de segurança crítica",
    );
  }

  // ── 3. Admin global com papel adicional coach NÃO é transferível ──────────
  {
    const adminCoachId = await createUser(`qa-transfer-admincoach-${stamp}@example.invalid`, `QA Transfer AdminCoach ${stamp}`);
    await admin.from("user_roles").insert({ user_id: adminCoachId, role: "admin" });
    const { error } = await adminClient.rpc("transfer_coach_to_company", {
      _coach_user_id: adminCoachId, _target_company_id: companyB.id, _role: "coach", _student_ids: [],
    });
    record(
      "Usuário com admin+coach NÃO é tratado como treinador transferível",
      !!error,
      error ? `bloqueado (${error.message})` : "ADMIN GLOBAL FOI TRANSFERIDO COMO TREINADOR — falha de segurança crítica",
    );
  }

  // ── 4. Empresa de destino precisa existir e estar ativa ────────────────────
  {
    const coachForBadCompanyId = await createUser(`qa-transfer-badcompany-${stamp}@example.invalid`, `QA Transfer BadCompany ${stamp}`);
    const { error: notFoundErr } = await adminClient.rpc("transfer_coach_to_company", {
      _coach_user_id: coachForBadCompanyId, _target_company_id: "00000000-0000-0000-0000-000000000000", _role: "coach", _student_ids: [],
    });
    record(
      "Empresa de destino inexistente é rejeitada",
      !!notFoundErr,
      notFoundErr ? `bloqueado (${notFoundErr.message})` : "ACEITOU EMPRESA INEXISTENTE",
    );

    const { data: inactiveCompany } = await adminClient
      .rpc("create_company_with_plan", { _name: `QA Transfer Inativa ${stamp}`, _slug: null, _plan: "basico", _billing_cycle: "annual" })
      .single();
    cleanup.companyIds.push(inactiveCompany.id);
    await adminClient.from("companies").update({ status: "inactive" }).eq("id", inactiveCompany.id);
    const { error: inactiveErr } = await adminClient.rpc("transfer_coach_to_company", {
      _coach_user_id: coachForBadCompanyId, _target_company_id: inactiveCompany.id, _role: "coach", _student_ids: [],
    });
    record(
      "Empresa de destino inativa é rejeitada",
      !!inactiveErr,
      inactiveErr ? `bloqueado (${inactiveErr.message})` : "ACEITOU EMPRESA INATIVA",
    );
  }

  // ── 5. Treinador sem empresa é vinculado (papel owner) — e companyB passa
  //        a ter DOIS owners (companyBExistingOwnerId + este) ───────────────
  {
    const coachNoCompanyId = await createUser(`qa-transfer-nocompany-${stamp}@example.invalid`, `QA Transfer NoCompany ${stamp}`);
    const { data, error } = await adminClient
      .rpc("transfer_coach_to_company", {
        _coach_user_id: coachNoCompanyId, _target_company_id: companyB.id, _role: "owner", _student_ids: [],
      })
      .single();
    record("Treinador sem empresa é vinculado com sucesso (papel owner)", !error && data?.role === "owner", error?.message);

    const { data: member } = await admin
      .from("company_members")
      .select("role, can_manage_students, can_manage_training")
      .eq("company_id", companyB.id)
      .eq("user_id", coachNoCompanyId)
      .single();
    record(
      "Vínculo criado com papel owner e permissões coerentes (can_manage_students=true, can_manage_training=true)",
      member?.role === "owner" && member?.can_manage_students === true && member?.can_manage_training === true,
      JSON.stringify(member),
    );

    const { count: ownerCount } = await admin
      .from("company_members")
      .select("id", { count: "exact", head: true })
      .eq("company_id", companyB.id)
      .eq("role", "owner");
    record("Empresa de destino agora tem 2 owners (vários owners permitidos)", ownerCount === 2, `count=${ownerCount}`);
  }

  // ── 6. Papel admin — permissões coerentes ──────────────────────────────────
  {
    const coachForAdminRoleId = await createUser(`qa-transfer-roleadmin-${stamp}@example.invalid`, `QA Transfer RoleAdmin ${stamp}`);
    const { error } = await adminClient.rpc("transfer_coach_to_company", {
      _coach_user_id: coachForAdminRoleId, _target_company_id: companyB.id, _role: "admin", _student_ids: [],
    });
    const { data: member } = await admin
      .from("company_members")
      .select("role, can_manage_students, can_manage_training")
      .eq("company_id", companyB.id)
      .eq("user_id", coachForAdminRoleId)
      .single();
    record(
      "Papel admin: vínculo criado com permissões coerentes (can_manage_students=true, can_manage_training=true)",
      !error && member?.role === "admin" && member?.can_manage_students === true && member?.can_manage_training === true,
      JSON.stringify({ error: error?.message, member }),
    );
  }

  // ── 7. Papel coach — permissões coerentes (can_manage_students=false) ─────
  {
    const coachForCoachRoleId = await createUser(`qa-transfer-rolecoach-${stamp}@example.invalid`, `QA Transfer RoleCoach ${stamp}`);
    const { error } = await adminClient.rpc("transfer_coach_to_company", {
      _coach_user_id: coachForCoachRoleId, _target_company_id: companyB.id, _role: "coach", _student_ids: [],
    });
    const { data: member } = await admin
      .from("company_members")
      .select("role, can_manage_students, can_manage_training")
      .eq("company_id", companyB.id)
      .eq("user_id", coachForCoachRoleId)
      .single();
    record(
      "Papel coach: vínculo criado com permissões coerentes (can_manage_students=false, can_manage_training=true)",
      !error && member?.role === "coach" && member?.can_manage_students === false && member?.can_manage_training === true,
      JSON.stringify({ error: error?.message, member }),
    );
  }

  // ── 8. Treinador COM empresa é transferido; empresa antiga fica sem owner ──
  const coachWithCompanyId = await createUser(`qa-transfer-withcompany-${stamp}@example.invalid`, `QA Transfer WithCompany ${stamp}`);
  await admin.from("company_members").insert({
    company_id: companyA.id, user_id: coachWithCompanyId, role: "owner", can_manage_students: true, can_manage_training: true,
  });
  const studentKeep = await seedStudent(`QA Transfer Aluno Fica ${stamp}`, coachWithCompanyId, companyA.id);
  const studentMove1 = await seedStudent(`QA Transfer Aluno Move1 ${stamp}`, coachWithCompanyId, companyA.id);
  const studentMove2 = await seedStudent(`QA Transfer Aluno Move2 ${stamp}`, coachWithCompanyId, companyA.id);

  // Testes e planilhas do aluno que permanece — usados depois para confirmar
  // que nada nessas tabelas foi tocado por uma transferência de OUTRO aluno.
  const { data: planRow } = await admin
    .from("training_plans")
    .insert({ student_id: studentMove1, coach_id: coachWithCompanyId, plan_type: "5km", payload: { nivel: 1 } })
    .select("id, updated_at")
    .single();
  const { data: testRow } = await admin
    .from("tests")
    .insert({ student_id: studentMove1, coach_id: coachWithCompanyId, test_type: "3km", duration_seconds: 900 })
    .select("id")
    .single();

  // companyA já acumulou outros membros fixture (companyOwnerId/companyAdminId
  // da seção 1) por reutilização entre seções — por isso a prova de "empresa
  // antiga pode ficar sem owner" compara antes/depois em vez de esperar 0
  // owners no total (a empresa continuaria com outros owners fixture,
  // sem relação nenhuma com este treinador).
  const { count: companyAOwnersBefore } = await admin
    .from("company_members")
    .select("id", { count: "exact", head: true })
    .eq("company_id", companyA.id)
    .eq("role", "owner");

  {
    const { data, error } = await adminClient
      .rpc("transfer_coach_to_company", {
        _coach_user_id: coachWithCompanyId,
        _target_company_id: companyB.id,
        _role: "coach",
        _student_ids: [studentMove1, studentMove2],
      })
      .single();
    record(
      "Treinador COM empresa é transferido com sucesso (transferência parcial: 2 de 3 alunos)",
      !error && data?.students_transferred === 2,
      JSON.stringify({ error: error?.message, data }),
    );

    const { count: oldCompanyMembers } = await admin
      .from("company_members")
      .select("id", { count: "exact", head: true })
      .eq("company_id", companyA.id)
      .eq("user_id", coachWithCompanyId);
    record("Vínculo anterior (empresa A) foi removido", oldCompanyMembers === 0, `count=${oldCompanyMembers}`);

    const { count: companyAOwnersAfter } = await admin
      .from("company_members")
      .select("id", { count: "exact", head: true })
      .eq("company_id", companyA.id)
      .eq("role", "owner");
    record(
      "Empresa A (antiga) perde este owner e pode ficar sem NENHUM (não é reposto automaticamente)",
      companyAOwnersAfter === companyAOwnersBefore - 1,
      `antes=${companyAOwnersBefore} depois=${companyAOwnersAfter}`,
    );

    // Prova isolada de "zero owners de verdade": empresa dedicada onde o
    // treinador transferido é o ÚNICO membro — nenhuma fixture de outra
    // seção compartilha esta empresa.
    const { data: soloCompany } = await adminClient
      .rpc("create_company_with_plan", { _name: `QA Transfer Solo ${stamp}`, _slug: null, _plan: "basico", _billing_cycle: "annual" })
      .single();
    cleanup.companyIds.push(soloCompany.id);
    const soloCoachId = await createUser(`qa-transfer-solo-${stamp}@example.invalid`, `QA Transfer Solo Owner ${stamp}`);
    await admin.from("company_members").insert({
      company_id: soloCompany.id, user_id: soloCoachId, role: "owner", can_manage_students: true, can_manage_training: true,
    });
    await adminClient.rpc("transfer_coach_to_company", {
      _coach_user_id: soloCoachId, _target_company_id: companyB.id, _role: "coach", _student_ids: [],
    });
    const { count: soloOwnersLeft } = await admin
      .from("company_members")
      .select("id", { count: "exact", head: true })
      .eq("company_id", soloCompany.id);
    record("Empresa dedicada fica com ZERO membros (nenhum owner) após seu único owner ser transferido", soloOwnersLeft === 0, `count=${soloOwnersLeft}`);

    const { data: studentKeepRow } = await admin.from("students").select("company_id, coach_id").eq("id", studentKeep).single();
    record(
      "Aluno NÃO selecionado permanece na empresa anterior, coach_id intacto",
      studentKeepRow?.company_id === companyA.id && studentKeepRow?.coach_id === coachWithCompanyId,
      JSON.stringify(studentKeepRow),
    );

    const { data: studentMove1Row } = await admin.from("students").select("company_id, coach_id").eq("id", studentMove1).single();
    const { data: studentMove2Row } = await admin.from("students").select("company_id, coach_id").eq("id", studentMove2).single();
    record(
      "Alunos selecionados foram movidos para a empresa de destino, coach_id preservado (mesmo treinador)",
      studentMove1Row?.company_id === companyB.id &&
        studentMove1Row?.coach_id === coachWithCompanyId &&
        studentMove2Row?.company_id === companyB.id &&
        studentMove2Row?.coach_id === coachWithCompanyId,
      JSON.stringify({ studentMove1Row, studentMove2Row }),
    );

    const { data: planAfter } = await admin.from("training_plans").select("id, student_id, plan_type, payload").eq("id", planRow.id).single();
    const { data: testAfter } = await admin.from("tests").select("id, student_id, test_type").eq("id", testRow.id).single();
    record(
      "Planilha do aluno transferido permanece intacta (mesmo id, mesmo student_id, mesmo conteúdo)",
      planAfter?.id === planRow.id && planAfter?.student_id === studentMove1 && planAfter?.plan_type === "5km" && planAfter?.payload?.nivel === 1,
      JSON.stringify(planAfter),
    );
    record(
      "Teste do aluno transferido permanece intacto (mesmo id, mesmo student_id)",
      testAfter?.id === testRow.id && testAfter?.student_id === studentMove1,
      JSON.stringify(testAfter),
    );
  }

  // ── 9. Transferência sem alunos (studentIds vazio) ─────────────────────────
  {
    const coachZeroId = await createUser(`qa-transfer-zero-${stamp}@example.invalid`, `QA Transfer Zero ${stamp}`);
    const zeroStudent = await seedStudent(`QA Transfer Zero Aluno ${stamp}`, coachZeroId, null);
    const { data, error } = await adminClient
      .rpc("transfer_coach_to_company", { _coach_user_id: coachZeroId, _target_company_id: companyB.id, _role: "coach", _student_ids: [] })
      .single();
    record("Transferência sem alunos: RPC sucesso, students_transferred=0", !error && data?.students_transferred === 0, JSON.stringify({ error: error?.message, data }));
    const { data: stillNoCompany } = await admin.from("students").select("company_id").eq("id", zeroStudent).single();
    record("Aluno permanece sem empresa quando nenhum foi selecionado", stillNoCompany?.company_id === null, JSON.stringify(stillNoCompany));
  }

  // ── 10. Transferência com TODOS os alunos ──────────────────────────────────
  {
    const coachAllId = await createUser(`qa-transfer-all-${stamp}@example.invalid`, `QA Transfer All ${stamp}`);
    const allStudent1 = await seedStudent(`QA Transfer All Aluno1 ${stamp}`, coachAllId, companyA.id);
    const allStudent2 = await seedStudent(`QA Transfer All Aluno2 ${stamp}`, coachAllId, companyA.id);
    const { data, error } = await adminClient
      .rpc("transfer_coach_to_company", {
        _coach_user_id: coachAllId, _target_company_id: companyB.id, _role: "coach", _student_ids: [allStudent1, allStudent2],
      })
      .single();
    record("Transferência com todos os alunos: students_transferred=2", !error && data?.students_transferred === 2, JSON.stringify({ error: error?.message, data }));
    const { count: remainingInA } = await admin
      .from("students")
      .select("id", { count: "exact", head: true })
      .in("id", [allStudent1, allStudent2])
      .eq("company_id", companyA.id);
    record("Nenhum dos alunos permanece na empresa antiga após transferência total", remainingInA === 0, `count=${remainingInA}`);
  }

  // ── 11. Aluno de OUTRO treinador não pode ser enviado — e a operação
  //         inteira é revertida (atomicidade) quando isso acontece ──────────
  {
    const coachMainId = await createUser(`qa-transfer-atomic-main-${stamp}@example.invalid`, `QA Transfer Atomic Main ${stamp}`);
    await admin.from("company_members").insert({
      company_id: companyA.id, user_id: coachMainId, role: "coach", can_manage_students: false, can_manage_training: true,
    });
    const ownStudent = await seedStudent(`QA Transfer Atomic Own ${stamp}`, coachMainId, companyA.id);

    const otherCoachId = await createUser(`qa-transfer-atomic-other-${stamp}@example.invalid`, `QA Transfer Atomic Other ${stamp}`);
    const otherStudent = await seedStudent(`QA Transfer Atomic Other Aluno ${stamp}`, otherCoachId, companyA.id);

    const { error } = await adminClient.rpc("transfer_coach_to_company", {
      _coach_user_id: coachMainId, _target_company_id: companyB.id, _role: "coach", _student_ids: [ownStudent, otherStudent],
    });
    record(
      "Tentativa com aluno de OUTRO treinador falha",
      !!error,
      error ? `bloqueado (${error.message})` : "ACEITOU ALUNO DE OUTRO TREINADOR — falha de segurança crítica",
    );

    // Atomicidade: nada deve ter mudado — nem o vínculo do treinador, nem o
    // aluno que SERIA legitimamente dele.
    const { data: memberStill } = await admin
      .from("company_members")
      .select("company_id, role")
      .eq("user_id", coachMainId)
      .single();
    record(
      "Falha intermediária reverte TUDO: vínculo do treinador continua na empresa original",
      memberStill?.company_id === companyA.id && memberStill?.role === "coach",
      JSON.stringify(memberStill),
    );
    const { data: ownStudentStill } = await admin.from("students").select("company_id").eq("id", ownStudent).single();
    record(
      "Falha intermediária reverte TUDO: aluno próprio (que seria válido) NÃO foi movido",
      ownStudentStill?.company_id === companyA.id,
      JSON.stringify(ownStudentStill),
    );
    const { data: otherStudentStill } = await admin.from("students").select("company_id, coach_id").eq("id", otherStudent).single();
    record(
      "Aluno do outro treinador permanece completamente intacto",
      otherStudentStill?.company_id === companyA.id && otherStudentStill?.coach_id === otherCoachId,
      JSON.stringify(otherStudentStill),
    );
  }

  // ── 12. Papel inválido / usuário inexistente / não-coach são rejeitados ──
  {
    const { error: notCoachErr } = await adminClient.rpc("transfer_coach_to_company", {
      _coach_user_id: globalAdminId, _target_company_id: companyB.id, _role: "coach", _student_ids: [],
    });
    record(
      "Usuário sem papel coach nenhum não pode ser transferido",
      !!notCoachErr,
      notCoachErr ? `bloqueado (${notCoachErr.message})` : "TRANSFERIU USUÁRIO SEM PAPEL COACH",
    );
  }

  // ── 13. Vínculo duplicado nunca é criado, mesmo transferindo repetidamente
  //         para a mesma empresa ─────────────────────────────────────────────
  {
    const coachRepeatId = await createUser(`qa-transfer-repeat-${stamp}@example.invalid`, `QA Transfer Repeat ${stamp}`);
    await adminClient.rpc("transfer_coach_to_company", { _coach_user_id: coachRepeatId, _target_company_id: companyB.id, _role: "coach", _student_ids: [] });
    await adminClient.rpc("transfer_coach_to_company", { _coach_user_id: coachRepeatId, _target_company_id: companyB.id, _role: "owner", _student_ids: [] });
    const { count } = await admin
      .from("company_members")
      .select("id", { count: "exact", head: true })
      .eq("user_id", coachRepeatId);
    record("Transferir repetidamente para a mesma empresa nunca duplica o vínculo", count === 1, `count=${count}`);
  }

  // ═══════════════════════════════════════════════════════════════════════
  // Aba Administração → Usuários: create_company_and_link_coach,
  // assign_runner_company, create_company_for_runner.
  // ═══════════════════════════════════════════════════════════════════════

  // ── 14. Não-admin não pode chamar nenhuma das 3 novas RPCs ────────────────
  {
    const ownerClient = await signIn(`qa-transfer-companyowner-${stamp}@example.invalid`);
    const dummyId = await createUser(`qa-usercompany-dummy-${stamp}@example.invalid`, `QA UserCompany Dummy ${stamp}`);
    const { error: e1 } = await ownerClient.rpc("create_company_and_link_coach", {
      _coach_user_id: dummyId, _company_name: "X", _plan: "basico", _billing_cycle: "annual", _student_ids: [],
    });
    record("Owner de empresa NÃO consegue chamar create_company_and_link_coach", !!e1, e1?.message);

    const { error: e2 } = await ownerClient.rpc("assign_runner_company", { _runner_user_id: dummyId });
    record("Owner de empresa NÃO consegue chamar assign_runner_company", !!e2, e2?.message);

    const { error: e3 } = await ownerClient.rpc("create_company_for_runner", { _runner_user_id: dummyId, _company_name: "X", _plan: "basico", _billing_cycle: "annual" });
    record("Owner de empresa NÃO consegue chamar create_company_for_runner", !!e3, e3?.message);
  }

  // ── 15. create_company_and_link_coach: coach sem empresa → nova empresa ───
  {
    const coachId = await createUser(`qa-usercompany-coachnew-${stamp}@example.invalid`, `QA UserCompany CoachNew ${stamp}`);
    const student1 = await seedStudent(`QA UserCompany CoachNew Aluno1 ${stamp}`, coachId, null);
    const student2 = await seedStudent(`QA UserCompany CoachNew Aluno2 ${stamp}`, coachId, null);

    const { data, error } = await adminClient
      .rpc("create_company_and_link_coach", {
        _coach_user_id: coachId,
        _company_name: `QA UserCompany CoachNew Empresa ${stamp}`,
        _plan: "basico",
        _billing_cycle: "annual",
        _student_ids: [student1],
      })
      .single();
    record("create_company_and_link_coach: coach sem empresa recebe nova empresa", !error && !!data?.company_id, error?.message);
    if (data?.company_id) cleanup.companyIds.push(data.company_id);

    const { data: member } = await admin
      .from("company_members")
      .select("role, can_manage_students, can_manage_training")
      .eq("company_id", data?.company_id)
      .eq("user_id", coachId)
      .single();
    record(
      "Treinador entra como owner com can_manage_students=true e can_manage_training=true",
      member?.role === "owner" && member?.can_manage_students === true && member?.can_manage_training === true,
      JSON.stringify(member),
    );

    const { data: history } = await admin
      .from("company_plan_history")
      .select("previous_plan, new_plan, origin")
      .eq("company_id", data?.company_id);
    record(
      "Histórico inicial correto (previous_plan=NULL, new_plan=basico, origin=company_creation)",
      (history ?? []).length === 1 && history[0].previous_plan === null && history[0].new_plan === "basico" && history[0].origin === "company_creation",
      JSON.stringify(history),
    );

    const { data: s1 } = await admin.from("students").select("company_id, coach_id").eq("id", student1).single();
    const { data: s2 } = await admin.from("students").select("company_id, coach_id").eq("id", student2).single();
    record(
      "Aluno selecionado foi transferido; aluno não selecionado permaneceu sem empresa; coach_id preservado nos dois",
      s1?.company_id === data?.company_id && s1?.coach_id === coachId && s2?.company_id === null && s2?.coach_id === coachId,
      JSON.stringify({ s1, s2 }),
    );
  }

  // ── 16. create_company_and_link_coach: coach COM empresa → nova empresa
  //         Completa (vínculo anterior removido) ────────────────────────────
  {
    const coachId = await createUser(`qa-usercompany-coachexisting-${stamp}@example.invalid`, `QA UserCompany CoachExisting ${stamp}`);
    await admin.from("company_members").insert({
      company_id: companyA.id, user_id: coachId, role: "coach", can_manage_students: false, can_manage_training: true,
    });

    const { data, error } = await adminClient
      .rpc("create_company_and_link_coach", {
        _coach_user_id: coachId,
        _company_name: `QA UserCompany CoachExisting Empresa ${stamp}`,
        _plan: "completo",
        _billing_cycle: "annual",
        _student_ids: [],
      })
      .single();
    record("create_company_and_link_coach: coach COM empresa recebe nova empresa Completa", !error && !!data?.company_id, error?.message);
    if (data?.company_id) cleanup.companyIds.push(data.company_id);

    const { data: company } = await admin.from("companies").select("plan").eq("id", data?.company_id).single();
    record("Nova empresa está no Plano Completo", company?.plan === "completo", JSON.stringify(company));

    const { count: oldMembership } = await admin
      .from("company_members")
      .select("id", { count: "exact", head: true })
      .eq("company_id", companyA.id)
      .eq("user_id", coachId);
    record("Vínculo anterior (empresa A) foi removido", oldMembership === 0, `count=${oldMembership}`);
  }

  // ── 17. create_company_and_link_coach: admin global / corredor puro
  //         rejeitados ────────────────────────────────────────────────────
  {
    const { error } = await adminClient.rpc("create_company_and_link_coach", {
      _coach_user_id: globalAdminId, _company_name: "X", _plan: "basico", _billing_cycle: "annual", _student_ids: [],
    });
    record("create_company_and_link_coach rejeita administrador global", !!error, error?.message);
  }
  {
    const pureRunnerId = await createRunnerUser(`qa-usercompany-purerunner1-${stamp}@example.invalid`, `QA UserCompany PureRunner1 ${stamp}`);
    const { error } = await adminClient.rpc("create_company_and_link_coach", {
      _coach_user_id: pureRunnerId, _company_name: "X", _plan: "basico", _billing_cycle: "annual", _student_ids: [],
    });
    record("create_company_and_link_coach rejeita corredor puro", !!error, error?.message);
  }

  // ── 18. assign_runner_company: runner sem empresa → empresa existente ────
  {
    const runnerId = await createRunnerUser(`qa-usercompany-runner1-${stamp}@example.invalid`, `QA UserCompany Runner1 ${stamp}`);
    const studentId = await seedRunnerStudent(runnerId, `QA UserCompany Runner1 Aluno ${stamp}`, null);

    const { data, error } = await adminClient
      .rpc("assign_runner_company", { _runner_user_id: runnerId, _target_company_id: companyB.id })
      .single();
    record("assign_runner_company: runner sem empresa é vinculado a empresa existente", !error && data?.company_id === companyB.id, error?.message);

    const { data: student } = await admin.from("students").select("company_id, coach_id, user_id").eq("id", studentId).single();
    record(
      "students.company_id atualizado, coach_id continua NULL, user_id preservado",
      student?.company_id === companyB.id && student?.coach_id === null && student?.user_id === runnerId,
      JSON.stringify(student),
    );

    const { count: memberCount } = await admin
      .from("company_members")
      .select("id", { count: "exact", head: true })
      .eq("user_id", runnerId);
    record("Nenhum company_members foi criado para o corredor", memberCount === 0, `count=${memberCount}`);

    // ── 19. Transferência: mesmo runner, outra empresa ──────────────────────
    const { error: transferErr } = await adminClient.rpc("assign_runner_company", { _runner_user_id: runnerId, _target_company_id: companyA.id });
    const { data: afterTransfer } = await admin.from("students").select("company_id").eq("id", studentId).single();
    record(
      "assign_runner_company: runner é transferido para outra empresa",
      !transferErr && afterTransfer?.company_id === companyA.id,
      JSON.stringify({ error: transferErr?.message, afterTransfer }),
    );

    // ── 20. Remoção: runner fica sem empresa ────────────────────────────────
    const { error: removeErr } = await adminClient.rpc("assign_runner_company", { _runner_user_id: runnerId, _target_company_id: null });
    const { data: afterRemove } = await admin.from("students").select("company_id").eq("id", studentId).single();
    record(
      "assign_runner_company: runner é removido da empresa (fica sem nenhuma)",
      !removeErr && afterRemove?.company_id === null,
      JSON.stringify({ error: removeErr?.message, afterRemove }),
    );
  }

  // ── 21. assign_runner_company: testes/planilhas do runner permanecem
  //         intactos após mudança de empresa ────────────────────────────────
  {
    const runnerId = await createRunnerUser(`qa-usercompany-runner2-${stamp}@example.invalid`, `QA UserCompany Runner2 ${stamp}`);
    const studentId = await seedRunnerStudent(runnerId, `QA UserCompany Runner2 Aluno ${stamp}`, companyA.id);
    const { data: planRow } = await admin
      .from("training_plans")
      .insert({ student_id: studentId, coach_id: null, plan_type: "5km", payload: { nivel: 3 } })
      .select("id")
      .single();
    const { data: testRow } = await admin
      .from("tests")
      .insert({ student_id: studentId, coach_id: null, test_type: "3km", duration_seconds: 800 })
      .select("id")
      .single();

    await adminClient.rpc("assign_runner_company", { _runner_user_id: runnerId, _target_company_id: companyB.id });

    const { data: planAfter } = await admin.from("training_plans").select("id, student_id, payload").eq("id", planRow.id).single();
    const { data: testAfter } = await admin.from("tests").select("id, student_id").eq("id", testRow.id).single();
    record(
      "Planilha e teste do corredor permanecem intactos (mesmo id, mesmo student_id) após mudança de empresa",
      planAfter?.id === planRow.id && planAfter?.student_id === studentId && planAfter?.payload?.nivel === 3 && testAfter?.id === testRow.id && testAfter?.student_id === studentId,
      JSON.stringify({ planAfter, testAfter }),
    );
  }

  // ── 22. assign_runner_company: corredor sem cadastro de aluno é rejeitado ──
  {
    const runnerNoStudentId = await createRunnerUser(`qa-usercompany-nostudent-${stamp}@example.invalid`, `QA UserCompany NoStudent ${stamp}`);
    const { error } = await adminClient.rpc("assign_runner_company", { _runner_user_id: runnerNoStudentId, _target_company_id: companyB.id });
    record("assign_runner_company rejeita corredor sem cadastro de aluno (onboarding incompleto)", !!error, error?.message);
  }

  // ── 23. assign_runner_company / create_company_for_runner: coach+runner
  //         dual role é rejeitado (deve seguir o fluxo de treinador) ────────
  {
    const dualId = await createUser(`qa-usercompany-dual-${stamp}@example.invalid`, `QA UserCompany Dual ${stamp}`);
    await seedRunnerStudent(dualId, `QA UserCompany Dual Aluno ${stamp}`, null);
    // já tem 'coach' via createUser; garante explicitamente que também tem 'runner'
    await admin.from("user_roles").insert({ user_id: dualId, role: "runner" });

    const { error: e1 } = await adminClient.rpc("assign_runner_company", { _runner_user_id: dualId, _target_company_id: companyB.id });
    record("assign_runner_company rejeita usuário coach+runner (deve usar fluxo de treinador)", !!e1, e1?.message);

    const { error: e2 } = await adminClient.rpc("create_company_for_runner", { _runner_user_id: dualId, _company_name: "X", _plan: "basico", _billing_cycle: "annual" });
    record("create_company_for_runner rejeita usuário coach+runner (deve usar fluxo de treinador)", !!e2, e2?.message);
  }

  // ── 24. assign_runner_company: admin global rejeitado ──────────────────────
  {
    const { error } = await adminClient.rpc("assign_runner_company", { _runner_user_id: globalAdminId, _target_company_id: companyB.id });
    record("assign_runner_company rejeita administrador global", !!error, error?.message);
  }

  // ── 25. assign_runner_company: empresa de destino inativa/inexistente ──────
  {
    const runnerId = await createRunnerUser(`qa-usercompany-runnerinactive-${stamp}@example.invalid`, `QA UserCompany RunnerInactive ${stamp}`);
    await seedRunnerStudent(runnerId, `QA UserCompany RunnerInactive Aluno ${stamp}`, null);

    const { data: inactiveCompany } = await adminClient
      .rpc("create_company_with_plan", { _name: `QA UserCompany Inativa ${stamp}`, _slug: null, _plan: "basico", _billing_cycle: "annual" })
      .single();
    cleanup.companyIds.push(inactiveCompany.id);
    await adminClient.from("companies").update({ status: "inactive" }).eq("id", inactiveCompany.id);

    const { error: inactiveErr } = await adminClient.rpc("assign_runner_company", { _runner_user_id: runnerId, _target_company_id: inactiveCompany.id });
    record("assign_runner_company rejeita empresa inativa", !!inactiveErr, inactiveErr?.message);

    const { error: notFoundErr } = await adminClient.rpc("assign_runner_company", {
      _runner_user_id: runnerId, _target_company_id: "00000000-0000-0000-0000-000000000000",
    });
    record("assign_runner_company rejeita empresa inexistente", !!notFoundErr, notFoundErr?.message);
  }

  // ── 26. create_company_for_runner: cria empresa e vincula SEM company_members ──
  {
    const runnerId = await createRunnerUser(`qa-usercompany-runnernew-${stamp}@example.invalid`, `QA UserCompany RunnerNew ${stamp}`);
    const studentId = await seedRunnerStudent(runnerId, `QA UserCompany RunnerNew Aluno ${stamp}`, null);

    const { data, error } = await adminClient
      .rpc("create_company_for_runner", {
        _runner_user_id: runnerId, _company_name: `QA UserCompany RunnerNew Empresa ${stamp}`, _plan: "completo", _billing_cycle: "annual",
      })
      .single();
    record("create_company_for_runner: empresa criada e corredor vinculado", !error && !!data?.company_id, error?.message);
    if (data?.company_id) cleanup.companyIds.push(data.company_id);

    const { data: company } = await admin.from("companies").select("plan").eq("id", data?.company_id).single();
    record("Nova empresa do corredor está no plano correto (completo)", company?.plan === "completo", JSON.stringify(company));

    const { data: student } = await admin.from("students").select("company_id").eq("id", studentId).single();
    record("Cadastro do corredor (students) foi vinculado à nova empresa", student?.company_id === data?.company_id, JSON.stringify(student));

    const { count: memberCount } = await admin
      .from("company_members")
      .select("id", { count: "exact", head: true })
      .eq("user_id", runnerId);
    record("Corredor NÃO virou owner nem membro (nenhum company_members criado)", memberCount === 0, `count=${memberCount}`);
  }

  // ── 27. create_company_for_runner: corredor sem cadastro de aluno rejeitado ──
  {
    const runnerNoStudentId = await createRunnerUser(`qa-usercompany-nostudent2-${stamp}@example.invalid`, `QA UserCompany NoStudent2 ${stamp}`);
    const { error } = await adminClient.rpc("create_company_for_runner", {
      _runner_user_id: runnerNoStudentId, _company_name: "X", _plan: "basico", _billing_cycle: "annual",
    });
    record("create_company_for_runner rejeita corredor sem cadastro de aluno", !!error, error?.message);
  }

  // ── 28. Operação inválida reverte tudo: nome de empresa vazio no meio de
  //         create_company_and_link_coach não deixa vínculo nem empresa ─────
  {
    const coachId = await createUser(`qa-usercompany-atomic-${stamp}@example.invalid`, `QA UserCompany Atomic ${stamp}`);
    const { error } = await adminClient.rpc("create_company_and_link_coach", {
      _coach_user_id: coachId, _company_name: "   ", _plan: "basico", _billing_cycle: "annual", _student_ids: [],
    });
    record("create_company_and_link_coach com nome inválido falha", !!error, error?.message);

    const { count: memberCount } = await admin.from("company_members").select("id", { count: "exact", head: true }).eq("user_id", coachId);
    record("Falha não deixou nenhum vínculo criado", memberCount === 0, `count=${memberCount}`);
  }
}

async function teardown() {
  for (const id of cleanup.studentIds) {
    try {
      await admin.from("students").delete().eq("id", id);
    } catch {
      /* best-effort cleanup */
    }
  }
  for (const id of cleanup.userIds) {
    try {
      await admin.auth.admin.deleteUser(id);
    } catch {
      /* best-effort cleanup */
    }
  }
  for (const id of cleanup.companyIds) {
    try {
      await admin.from("company_plan_history").delete().eq("company_id", id);
    } catch {
      /* best-effort cleanup */
    }
    try {
      await admin.from("company_members").delete().eq("company_id", id);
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

let exitCode = 0;
try {
  await main();
} catch (err) {
  console.error("FATAL:", err.message ?? err);
  exitCode = 1;
} finally {
  await teardown();
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
process.exitCode = exitCode || (failed.length > 0 ? 1 : 0);
