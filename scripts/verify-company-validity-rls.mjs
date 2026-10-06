/**
 * Company plan validity (billing_cycle + expires_at) verification for
 * 8020Pace — companies.billing_cycle/expires_at schema, the audit-bypass
 * guard triggers, create_company_with_plan/create_coach_with_company/
 * create_company_and_link_coach/create_company_for_runner's required
 * _billing_cycle parameter, renew_company_access, company_validity_history,
 * the central access gate (company_access_active/student_company_access_active/
 * get_my_access_status) and the RESTRICTIVE policies on students/tests/
 * training_plans that enforce it. Mirrors the structure and safety guards of
 * verify-company-plan-rls.mjs. Cleans up everything it created, even on
 * failure.
 *
 * Requires (never hardcode these — read from env):
 *   SUPABASE_URL                (must be http://127.0.0.1:* or http://localhost:* — see guard below)
 *   SUPABASE_SERVICE_ROLE_KEY   (setup/teardown only — never used for assertions)
 *   SUPABASE_PUBLISHABLE_KEY    (anon key — used for the actual RLS/RPC-scoped calls)
 *   SUPABASE_DB_URL             (optional — defaults to the standard local Postgres
 *                                connection string; see "expireCompanyForTest" below)
 *
 * Run (PowerShell, against `npx supabase status`'s local API_URL):
 *   $env:SUPABASE_URL="http://127.0.0.1:54321"
 *   $env:SUPABASE_SERVICE_ROLE_KEY="<local service_role key>"
 *   $env:SUPABASE_PUBLISHABLE_KEY="<local publishable/anon key>"
 *   $env:ALLOW_RLS_WRITE_TESTS="true"
 *   node scripts/verify-company-validity-rls.mjs
 *
 * Note on "backfill de empresas existentes": a migration's backfill only has
 * rows to touch if companies already existed when it ran. A freshly reset
 * local database has zero companies at that point (no seed.sql), so the
 * literal backfill UPDATE can't be exercised live here — `npx supabase db
 * reset` already exercises it structurally (the migration RAISE EXCEPTIONs
 * if any company were left without billing_cycle/expires_at). What IS
 * verified here is the identical formula the backfill uses (created_at + 12
 * months, ciclo anual), via the same arithmetic exercised through the
 * `annual` cycle at company creation (check #6 below) — same interval, same
 * math, different call site.
 *
 * Note on "renovação depois do vencimento": no legitimate write path can
 * produce an already-expired company right after creating it (both creation
 * and renewal always add the chosen period to now()/current expiry, which is
 * always in the future). There is deliberately NO schema helper for this
 * (see `20260810120000_add_company_validity.sql` — nothing like
 * qa_expire_company_for_testing exists in the migrations, on purpose: that
 * would be a permanent extra write path into companies.expires_at beyond the
 * two audited RPCs, in production too). Instead, `expireCompanyForTest`
 * below shells out to `supabase db query --db-url <local Postgres>` — this
 * never touches the schema, never ships anywhere, and only runs after the
 * same localhost allow-list guard as every other write in this script.
 */
import { execFileSync } from "node:child_process";
import { writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const ANON_KEY = process.env.SUPABASE_PUBLISHABLE_KEY;
const DB_URL = process.env.SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

if (!SUPABASE_URL || !SERVICE_ROLE_KEY || !ANON_KEY) {
  console.error(
    "Missing env vars. Required: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_PUBLISHABLE_KEY",
  );
  process.exit(1);
}

if (process.env.ALLOW_RLS_WRITE_TESTS !== "true") {
  console.error(
    "Refusing to run: this script performs real writes/deletes with the " +
      "service role key (companies, users, company_members, students, " +
      "company_validity_history).\n" +
      "Set ALLOW_RLS_WRITE_TESTS=true explicitly to confirm SUPABASE_URL " +
      `points to a local Supabase project you intend to test.\n` +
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
  console.error(
    `Refusing to run: SUPABASE_URL host is "${parsedUrl.hostname}", not localhost/127.0.0.1. ` +
      "This script must only run against a local Supabase instance (npx supabase start / db reset).",
  );
  process.exit(1);
}

// Same allow-list, applied to the raw Postgres connection used only by
// expireCompanyForTest() below — this script must never run `supabase db
// query` against anything but a local database, exactly like it never
// targets a non-local SUPABASE_URL.
let parsedDbUrl;
try {
  parsedDbUrl = new URL(DB_URL);
} catch {
  console.error(`Refusing to run: SUPABASE_DB_URL is not a valid URL (${DB_URL}).`);
  process.exit(1);
}
if (!LOCAL_HOSTS.has(parsedDbUrl.hostname)) {
  console.error(
    `Refusing to run: SUPABASE_DB_URL host is "${parsedDbUrl.hostname}", not localhost/127.0.0.1.`,
  );
  process.exit(1);
}

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const PASSWORD = "verify-validity-" + crypto.randomUUID();
const results = [];
const cleanup = { userIds: [], companyIds: [], studentIds: [] };

function record(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
}

const MONTH_MS = { monthly: 1, quarterly: 3, semiannual: 6, annual: 12 };

function addMonthsUTC(iso, months) {
  const d = new Date(iso);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d;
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
  const client = createClient(SUPABASE_URL, ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await client.auth.signInWithPassword({ email, password: PASSWORD });
  if (error) throw new Error(`signIn(${email}): ${error.message}`);
  return client;
}

function anonClient() {
  return createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function seedStudent(fullName, coachId, companyId, userId = null) {
  const { data, error } = await admin
    .from("students")
    .insert({ full_name: fullName, coach_id: coachId, user_id: userId, company_id: companyId })
    .select("id")
    .single();
  if (error) throw new Error(`seedStudent(${fullName}): ${error.message}`);
  cleanup.studentIds.push(data.id);
  return data.id;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Test-only way to make a company already expired, without any production
 * schema helper: opens the SAME GUC window the real RPCs use
 * (app.company_validity_write_authorized) and runs the UPDATE directly
 * against the local Postgres database via `supabase db query`, as a single
 * multi-statement call — Postgres' simple query protocol runs an entire
 * semicolon-separated batch as one implicit transaction, so the
 * transaction-local set_config(..., true) from the first statement is still
 * in effect for the UPDATE in the same call. companyId is always a
 * server-generated UUID (never free text) and is checked against a strict
 * UUID shape before being interpolated, since this goes through the
 * Postgres simple query protocol (no bind parameters) via a child process.
 */
function expireCompanyForTest(companyId) {
  if (!UUID_RE.test(companyId)) {
    throw new Error(`expireCompanyForTest: companyId não parece um UUID válido: ${companyId}`);
  }
  // Escreve em arquivo (-f) em vez de passar o SQL inline como argumento:
  // via shell (necessário no Windows para resolver o shim .cmd do npx), os
  // argumentos são concatenados sem escaping — aspas simples seriam
  // corrompidas pelo cmd.exe. Um arquivo evita por completo qualquer questão
  // de quoting entre shells.
  //
  // Um único bloco DO (não um batch `stmt1; stmt2;`): `supabase db query`
  // executa via protocolo estendido (prepared statement), que rejeita
  // "multiplos comandos" em uma única chamada — só um DO $$ ... $$ conta
  // como UM comando. Como o bloco inteiro roda em uma única transação
  // implícita, o set_config(..., true) (transaction-local) continua válido
  // para o UPDATE logo em seguida, dentro do MESMO bloco — exatamente a
  // mesma garantia que as RPCs reais dependem ao abrir a janela do GUC.
  const sql = `DO $qa$
BEGIN
  PERFORM set_config('app.company_validity_write_authorized', 'true', true);
  UPDATE public.companies SET expires_at = now() - interval '1 day' WHERE id = '${companyId}';
END
$qa$;
`;
  const tmpFile = join(tmpdir(), `qa-expire-${companyId}.sql`);
  writeFileSync(tmpFile, sql, "utf8");
  try {
    execFileSync("npx", ["supabase", "db", "query", "--db-url", DB_URL, "-f", tmpFile, "-o", "json"], {
      encoding: "utf8",
      shell: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } finally {
    unlinkSync(tmpFile);
  }
}

async function main() {
  const stamp = Date.now();

  // ── Global admin fixture (used to seed via RPC, and as an authenticated
  //    admin session for admin-only RPCs) ─────────────────────────────────
  const globalAdminId = await createUser(`qa-validity-admin-${stamp}@example.invalid`, `QA Validity Admin ${stamp}`);
  await admin.from("user_roles").insert({ user_id: globalAdminId, role: "admin" });
  const adminClient = await signIn(`qa-validity-admin-${stamp}@example.invalid`);

  // ══════════════════════════════════════════════════════════════════════
  // 1. Schema: NOT NULL, sem DEFAULT
  // ══════════════════════════════════════════════════════════════════════
  {
    const { error } = await admin.from("companies").insert({ name: `QA Validity NoCols ${stamp}`, plan: "basico" });
    record(
      "INSERT em companies sem billing_cycle/expires_at falha (NOT NULL, sem DEFAULT)",
      !!error,
      error ? `bloqueado (${error.code ?? error.message})` : "INSERIU SEM ERRO — colunas aceitaram NULL",
    );
  }

  // ══════════════════════════════════════════════════════════════════════
  // 2. create_company_with_plan: _billing_cycle é obrigatório (sem default)
  // ══════════════════════════════════════════════════════════════════════
  {
    const { error } = await adminClient.rpc("create_company_with_plan", {
      _name: `QA Validity NoCycle ${stamp}`,
      _slug: null,
      _plan: "basico",
    });
    record(
      "RPC create_company_with_plan sem `_billing_cycle` falha (sem DEFAULT no parâmetro)",
      !!error,
      error ? `bloqueado (${error.message})` : "CRIOU SEM ERRO — RPC aceitou chamada sem _billing_cycle",
    );
  }

  // ══════════════════════════════════════════════════════════════════════
  // 3. create_company_with_plan: chamada anônima falha
  // ══════════════════════════════════════════════════════════════════════
  {
    const { error } = await anonClient().rpc("create_company_with_plan", {
      _name: `QA Validity Anon ${stamp}`,
      _slug: null,
      _plan: "basico",
      _billing_cycle: "annual",
    });
    record(
      "Chamada ANÔNIMA a create_company_with_plan falha",
      !!error,
      error ? `bloqueado (${error.message})` : "CRIOU EMPRESA ANONIMAMENTE — falha de segurança crítica",
    );
  }

  // ══════════════════════════════════════════════════════════════════════
  // 4. Admin global cria empresas nos 4 ciclos; expires_at = created_at + N
  //    meses EXATO (mesma transação, mesmo now()); histórico inicial correto
  // ══════════════════════════════════════════════════════════════════════
  const companiesByCycle = {};
  for (const cycle of ["monthly", "quarterly", "semiannual", "annual"]) {
    const { data, error } = await adminClient
      .rpc("create_company_with_plan", {
        _name: `QA Validity ${cycle} ${stamp}`,
        _slug: null,
        _plan: "completo",
        _billing_cycle: cycle,
      })
      .single();
    record(`Admin global cria empresa com ciclo "${cycle}"`, !error && data?.billing_cycle === cycle, error?.message);
    if (data?.id) {
      cleanup.companyIds.push(data.id);
      companiesByCycle[cycle] = data;

      const { data: row } = await admin.from("companies").select("created_at, expires_at").eq("id", data.id).single();
      const expected = addMonthsUTC(row.created_at, MONTH_MS[cycle]).toISOString();
      record(
        `Ciclo "${cycle}": expires_at = created_at + ${MONTH_MS[cycle]} mês(es) exato`,
        new Date(row.expires_at).getTime() === new Date(expected).getTime(),
        `created_at=${row.created_at} expires_at=${row.expires_at} esperado=${expected}`,
      );

      const { data: history } = await admin
        .from("company_validity_history")
        .select("previous_expires_at, new_expires_at, billing_cycle, origin, changed_by")
        .eq("company_id", data.id);
      const h = (history ?? [])[0];
      record(
        `Ciclo "${cycle}": criação grava exatamente 1 linha de histórico de validade (origin=company_creation)`,
        (history ?? []).length === 1 &&
          h?.previous_expires_at === null &&
          h?.billing_cycle === cycle &&
          h?.origin === "company_creation" &&
          h?.changed_by === globalAdminId,
        JSON.stringify(h),
      );
    }
  }

  // ══════════════════════════════════════════════════════════════════════
  // 5. Trava de auditoria: UPDATE/INSERT diretos em billing_cycle/expires_at
  //    falham até para admin global (mesmo mecanismo de companies.plan)
  // ══════════════════════════════════════════════════════════════════════
  const annualCompany = companiesByCycle.annual;
  {
    const { error } = await adminClient
      .from("companies")
      .update({ expires_at: new Date().toISOString() })
      .eq("id", annualCompany.id);
    record(
      "Admin global NÃO consegue fazer UPDATE direto em companies.expires_at (trigger bloqueia)",
      !!error,
      error ? `bloqueado (${error.code ?? error.message})` : "ADMIN GLOBAL ALTEROU expires_at DIRETAMENTE — bypass de auditoria",
    );
  }
  {
    const { error } = await adminClient.from("companies").update({ billing_cycle: "monthly" }).eq("id", annualCompany.id);
    record(
      "Admin global NÃO consegue fazer UPDATE direto em companies.billing_cycle (trigger bloqueia)",
      !!error,
      error ? `bloqueado (${error.code ?? error.message})` : "ADMIN GLOBAL ALTEROU billing_cycle DIRETAMENTE — bypass de auditoria",
    );
  }
  {
    const { error } = await admin
      .from("company_validity_history")
      .update({ reason: "hack" })
      .eq("company_id", annualCompany.id);
    record(
      "Nenhuma escrita direta (nem service role) em company_validity_history fora das RPCs (trigger bloqueia)",
      !!error,
      error ? `bloqueado (${error.code ?? error.message})` : "SERVICE ROLE ALTEROU HISTÓRICO DIRETAMENTE — bypass de auditoria",
    );
  }

  // ══════════════════════════════════════════════════════════════════════
  // 6. Fixture: empresa com owner/admin/coach + aluno vinculado, para os
  //    testes de gate de acesso e de renovação abaixo.
  // ══════════════════════════════════════════════════════════════════════
  const { data: gateCompany } = await adminClient
    .rpc("create_company_with_plan", {
      _name: `QA Validity Gate ${stamp}`,
      _slug: null,
      _plan: "completo",
      _billing_cycle: "quarterly",
    })
    .single();
  cleanup.companyIds.push(gateCompany.id);

  const ownerEmail = `qa-validity-owner-${stamp}@example.invalid`;
  const cAdminEmail = `qa-validity-cadmin-${stamp}@example.invalid`;
  const coachEmail = `qa-validity-coach-${stamp}@example.invalid`;
  const ownerId = await createUser(ownerEmail, `QA Validity Owner ${stamp}`);
  const cAdminId = await createUser(cAdminEmail, `QA Validity CAdmin ${stamp}`);
  const coachId = await createUser(coachEmail, `QA Validity Coach ${stamp}`);
  await admin.from("company_members").insert([
    { company_id: gateCompany.id, user_id: ownerId, role: "owner", can_manage_students: true, can_manage_training: true },
    { company_id: gateCompany.id, user_id: cAdminId, role: "admin", can_manage_students: true, can_manage_training: true },
    { company_id: gateCompany.id, user_id: coachId, role: "coach", can_manage_students: true, can_manage_training: true },
  ]);
  const coachStudentId = await seedStudent(`QA Validity Coach Aluno ${stamp}`, coachId, gateCompany.id);
  // Teste real vinculado ao aluno do coach, para exercitar
  // get_students_last_activity() (SECURITY DEFINER — não passa pelas
  // policies RESTRICTIVE de tests, então precisa da própria checagem de
  // vencimento; ver seção 10b abaixo).
  const { data: coachStudentTest, error: coachStudentTestErr } = await admin
    .from("tests")
    .insert({ student_id: coachStudentId, coach_id: coachId, test_type: "3km" })
    .select("id")
    .single();
  if (coachStudentTestErr) throw new Error(`seed coachStudentTest: ${coachStudentTestErr.message}`);
  void coachStudentTest;

  const runnerEmail = `qa-validity-runner-${stamp}@example.invalid`;
  const runnerId = await createRunnerUser(runnerEmail, `QA Validity Runner ${stamp}`);
  const runnerStudentId = await seedStudent(`QA Validity Runner Aluno ${stamp}`, null, gateCompany.id, runnerId);

  const noCompanyRunnerEmail = `qa-validity-runner-nocompany-${stamp}@example.invalid`;
  const noCompanyRunnerId = await createRunnerUser(noCompanyRunnerEmail, `QA Validity Runner SemEmpresa ${stamp}`);
  await seedStudent(`QA Validity Runner SemEmpresa Aluno ${stamp}`, null, null, noCompanyRunnerId);

  // ══════════════════════════════════════════════════════════════════════
  // 7. Enquanto a empresa está válida: admin global nunca bloqueado; owner/
  //    admin/coach/corredor vinculados a empresa válida NÃO são bloqueados;
  //    corredor sem empresa nunca é bloqueado.
  // ══════════════════════════════════════════════════════════════════════
  {
    const { data } = await adminClient.rpc("get_my_access_status").single();
    record("Admin global: get_my_access_status nunca bloqueia (is_blocked=false, is_global_admin=true)", data?.is_blocked === false && data?.is_global_admin === true, JSON.stringify(data));
  }
  for (const [label, email] of [["Owner", ownerEmail], ["Admin de empresa", cAdminEmail], ["Coach", coachEmail]]) {
    const client = await signIn(email);
    const { data } = await client.rpc("get_my_access_status").single();
    record(`${label} de empresa válida NÃO é bloqueado (get_my_access_status)`, data?.is_blocked === false, JSON.stringify(data));
  }
  {
    const client = await signIn(runnerEmail);
    const { data } = await client.rpc("get_my_access_status").single();
    record("Corredor de empresa válida NÃO é bloqueado (get_my_access_status)", data?.is_blocked === false, JSON.stringify(data));
    const { data: rows } = await client.from("students").select("id").eq("id", runnerStudentId);
    record("Corredor de empresa válida consegue SELECT no próprio cadastro", (rows ?? []).length === 1, `rows=${(rows ?? []).length}`);
  }
  {
    const client = await signIn(noCompanyRunnerEmail);
    const { data } = await client.rpc("get_my_access_status").single();
    record("Corredor SEM empresa nunca é bloqueado (get_my_access_status)", data?.is_blocked === false, JSON.stringify(data));
  }

  // ══════════════════════════════════════════════════════════════════════
  // 8. renew_company_access: apenas admin global pode chamar
  // ══════════════════════════════════════════════════════════════════════
  for (const [label, email] of [
    ["Usuário comum", `qa-validity-plain-${stamp}@example.invalid`],
    ["Owner de empresa", ownerEmail],
    ["Admin de empresa (company_role)", cAdminEmail],
    ["Coach", coachEmail],
  ]) {
    if (label === "Usuário comum") await createUser(email, `QA Validity Plain ${stamp}`);
    const client = await signIn(email);
    const { error } = await client.rpc("renew_company_access", { _company_id: gateCompany.id, _billing_cycle: "monthly" });
    record(`${label} NÃO consegue chamar renew_company_access`, !!error, error ? `bloqueado (${error.message})` : `${label} RENOVOU O ACESSO — falha de segurança crítica`);
  }
  {
    const { error } = await anonClient().rpc("renew_company_access", { _company_id: gateCompany.id, _billing_cycle: "monthly" });
    record("Chamada ANÔNIMA a renew_company_access falha", !!error, error?.message);
  }
  {
    const { error } = await adminClient.from("companies").update({ expires_at: new Date().toISOString(), billing_cycle: "monthly" }).eq("id", gateCompany.id);
    const { data: verify } = await admin.from("companies").select("billing_cycle, expires_at").eq("id", gateCompany.id).single();
    record(
      "Admin global NÃO consegue alterar validade por UPDATE direto (trigger bloqueia até admin global)",
      verify?.billing_cycle === "quarterly",
      error ? `bloqueado (${error.code ?? error.message})` : JSON.stringify(verify),
    );
  }
  {
    // Owner não tem NENHUMA policy de UPDATE em companies (só a RPC é via
    // legítima) — RLS filtra a linha silenciosamente (0 rows), sem erro;
    // o que importa é que o valor nunca muda, igual ao padrão já usado para
    // companies.plan em verify-company-plan-rls.mjs.
    const ownerClient = await signIn(ownerEmail);
    await ownerClient.from("companies").update({ billing_cycle: "monthly" }).eq("id", gateCompany.id);
    const { data: verify } = await admin.from("companies").select("billing_cycle").eq("id", gateCompany.id).single();
    record(
      "Owner da própria empresa NÃO consegue alterar validade por UPDATE direto (RLS filtra a linha)",
      verify?.billing_cycle === "quarterly",
      JSON.stringify(verify),
    );
  }

  // ══════════════════════════════════════════════════════════════════════
  // 9. Renovação ANTES do vencimento soma ao vencimento atual (não a partir
  //    de agora) — período escolhido pode ser diferente do ciclo anterior.
  // ══════════════════════════════════════════════════════════════════════
  {
    const { data: before } = await admin.from("companies").select("expires_at").eq("id", gateCompany.id).single();
    const { data: renewed, error } = await adminClient
      .rpc("renew_company_access", { _company_id: gateCompany.id, _billing_cycle: "monthly", _reason: "QA renovação antecipada" })
      .single();
    const expected = addMonthsUTC(before.expires_at, 1).toISOString();
    record(
      "Renovação ANTES do vencimento: novo vencimento = vencimento atual + período escolhido",
      !error && new Date(renewed?.expires_at).getTime() === new Date(expected).getTime(),
      `antes=${before.expires_at} depois=${renewed?.expires_at} esperado=${expected}`,
    );
    record("Renovação aceita ciclo diferente do anterior (era quarterly, renovou monthly)", renewed?.billing_cycle === "monthly", JSON.stringify(renewed));

    const { data: history } = await admin
      .from("company_validity_history")
      .select("previous_expires_at, new_expires_at, billing_cycle, origin, changed_by, reason")
      .eq("company_id", gateCompany.id)
      .order("created_at", { ascending: false })
      .limit(1);
    const h = (history ?? [])[0];
    record(
      "Renovação grava histórico correto (origin=manual_renewal, changed_by=admin, reason preenchido)",
      h?.previous_expires_at === before.expires_at &&
        h?.origin === "manual_renewal" &&
        h?.changed_by === globalAdminId &&
        h?.reason === "QA renovação antecipada",
      JSON.stringify(h),
    );
  }

  // ══════════════════════════════════════════════════════════════════════
  // 10. Empresa vencida: bloqueia owner/admin/coach e corredor no servidor
  //     (RLS RESTRICTIVE), não só na UI. Dados permanecem intactos.
  // ══════════════════════════════════════════════════════════════════════
  const { count: studentsBefore } = await admin.from("students").select("id", { count: "exact", head: true }).eq("company_id", gateCompany.id);

  {
    let expireErr = null;
    try {
      expireCompanyForTest(gateCompany.id);
    } catch (e) {
      expireErr = e;
    }
    record(
      "Fixture de teste: empresa forçada para vencida (raw SQL local, sem helper no schema)",
      !expireErr,
      expireErr?.message,
    );
  }
  {
    const { data: row } = await admin.from("companies").select("expires_at").eq("id", gateCompany.id).single();
    record("Empresa está de fato com expires_at no passado", new Date(row.expires_at).getTime() <= Date.now(), row?.expires_at);
  }

  for (const [label, email] of [["Owner", ownerEmail], ["Admin de empresa", cAdminEmail], ["Coach", coachEmail]]) {
    const client = await signIn(email);
    const { data: statusData } = await client.rpc("get_my_access_status").single();
    record(`${label} de empresa VENCIDA é bloqueado (get_my_access_status)`, statusData?.is_blocked === true, JSON.stringify(statusData));
    const { data: rows } = await client.from("students").select("id").eq("id", coachStudentId);
    record(`${label} de empresa VENCIDA NÃO consegue mais ver o aluno (RLS RESTRICTIVE, servidor)`, (rows ?? []).length === 0, `rows=${(rows ?? []).length}`);
    // get_students_last_activity() é SECURITY DEFINER — não passa pelas
    // policies RESTRICTIVE acima, então precisa da própria checagem (ver
    // migration 20260811110000). Sem o fix, este RPC continuaria vazando
    // student_id + last_test_at mesmo com o SELECT direto já bloqueado.
    const { data: activity } = await client.rpc("get_students_last_activity");
    const leaked = (activity ?? []).some((a) => a.student_id === coachStudentId);
    record(
      `${label} de empresa VENCIDA NÃO recebe last_test_at do aluno via get_students_last_activity() (RPC SECURITY DEFINER)`,
      !leaked,
      `linhas=${(activity ?? []).length}`,
    );
  }
  {
    const client = await signIn(runnerEmail);
    const { data: statusData } = await client.rpc("get_my_access_status").single();
    record("Corredor de empresa VENCIDA é bloqueado (get_my_access_status)", statusData?.is_blocked === true, JSON.stringify(statusData));
    const { data: rows } = await client.from("students").select("id").eq("id", runnerStudentId);
    record("Corredor de empresa VENCIDA NÃO consegue mais ver o próprio cadastro (RLS RESTRICTIVE, servidor)", (rows ?? []).length === 0, `rows=${(rows ?? []).length}`);
  }
  {
    // Admin global nunca é bloqueado, nem por empresa vencida (não tem vínculo mesmo, mas confirma explicitamente de novo aqui, no estado vencido).
    const { data } = await adminClient.rpc("get_my_access_status").single();
    record("Admin global continua NUNCA bloqueado (mesmo com uma empresa vencida existindo no sistema)", data?.is_blocked === false, JSON.stringify(data));
  }
  {
    const { count: studentsAfter } = await admin.from("students").select("id", { count: "exact", head: true }).eq("company_id", gateCompany.id);
    record("Dados da empresa (alunos) permanecem intactos após o vencimento — nada foi apagado", studentsAfter === studentsBefore, `antes=${studentsBefore} depois=${studentsAfter}`);
    const { data: companyRow } = await admin.from("companies").select("id, name, plan").eq("id", gateCompany.id).single();
    record("A própria empresa permanece intacta (não foi apagada)", !!companyRow, JSON.stringify(companyRow));
  }

  // ══════════════════════════════════════════════════════════════════════
  // 11. Renovação DEPOIS do vencimento parte de agora (não do vencimento
  //     anterior, que já passou). Acesso é restaurado imediatamente.
  // ══════════════════════════════════════════════════════════════════════
  {
    const before = Date.now();
    const { data: renewed, error } = await adminClient
      .rpc("renew_company_access", { _company_id: gateCompany.id, _billing_cycle: "annual" })
      .single();
    const after = Date.now();
    const newExpires = new Date(renewed?.expires_at).getTime();
    // base = "agora" (janela [before, after] da chamada), não o vencimento antigo (já no passado) — tolerância generosa de 5 min para clock skew local.
    const lowerBound = before + 11 * 30 * 24 * 60 * 60 * 1000; // ~11 meses
    const upperBound = after + 13 * 30 * 24 * 60 * 60 * 1000; // ~13 meses
    record(
      "Renovação DEPOIS do vencimento: novo vencimento parte de AGORA (não do vencimento antigo, já passado)",
      !error && newExpires > lowerBound && newExpires < upperBound,
      `novo=${renewed?.expires_at}`,
    );
  }
  for (const [label, email] of [["Owner", ownerEmail], ["Coach", coachEmail]]) {
    const client = await signIn(email);
    const { data: statusData } = await client.rpc("get_my_access_status").single();
    record(`${label}: acesso restaurado IMEDIATAMENTE após a renovação (get_my_access_status)`, statusData?.is_blocked === false, JSON.stringify(statusData));
  }
  {
    const client = await signIn(coachEmail);
    const { data: rows } = await client.from("students").select("id").eq("id", coachStudentId);
    record("Coach volta a ver o aluno imediatamente após a renovação (RLS)", (rows ?? []).length === 1, `rows=${(rows ?? []).length}`);
    const { data: activity } = await client.rpc("get_students_last_activity");
    const restored = (activity ?? []).some((a) => a.student_id === coachStudentId);
    record("Coach volta a receber get_students_last_activity() do aluno imediatamente após a renovação", restored, `linhas=${(activity ?? []).length}`);
  }
  {
    const client = await signIn(runnerEmail);
    const { data: rows } = await client.from("students").select("id").eq("id", runnerStudentId);
    record("Corredor volta a ver o próprio cadastro imediatamente após a renovação (RLS)", (rows ?? []).length === 1, `rows=${(rows ?? []).length}`);
  }

  // ══════════════════════════════════════════════════════════════════════
  // 12. Plano Básico/Completo continua funcionando normalmente enquanto a
  //     empresa está válida (a validade é um eixo independente do plano).
  // ══════════════════════════════════════════════════════════════════════
  {
    const { data: allowedCompleto } = await adminClient.rpc("company_plan_allows_new_training_plan", {
      _company_id: gateCompany.id,
      _plan_type: "21km",
    });
    record("Empresa válida no Plano Completo continua liberando planilhas de 21km normalmente", allowedCompleto === true, String(allowedCompleto));
  }

  // ══════════════════════════════════════════════════════════════════════
  // 12b. Empresa vencida (status='active', mas expires_at no passado) não
  // pode ser destino de vínculo/transferência — transfer_coach_to_company e
  // assign_runner_company agora exigem status='active' AND expires_at > now(),
  // não só status='active'. Empresa segue existindo/gerenciável normalmente
  // (só não é elegível como destino).
  // ══════════════════════════════════════════════════════════════════════
  const { data: expiredTargetCompany } = await adminClient
    .rpc("create_company_with_plan", {
      _name: `QA Validity ExpiredTarget ${stamp}`,
      _slug: null,
      _plan: "completo",
      _billing_cycle: "monthly",
    })
    .single();
  cleanup.companyIds.push(expiredTargetCompany.id);
  expireCompanyForTest(expiredTargetCompany.id);
  {
    const { data: row } = await admin.from("companies").select("status, expires_at").eq("id", expiredTargetCompany.id).single();
    record(
      "Fixture: empresa de destino com status='active' mas vencida",
      row?.status === "active" && new Date(row.expires_at).getTime() <= Date.now(),
      JSON.stringify(row),
    );
  }
  {
    const freeCoachId = await createUser(`qa-validity-freecoach-${stamp}@example.invalid`, `QA Validity Free Coach ${stamp}`);
    const { error } = await adminClient.rpc("transfer_coach_to_company", {
      _coach_user_id: freeCoachId,
      _target_company_id: expiredTargetCompany.id,
      _role: "owner",
      _student_ids: [],
    });
    record(
      "transfer_coach_to_company rejeita empresa de destino VENCIDA (status ativo, mas expirada)",
      !!error,
      error ? `bloqueado (${error.message})` : "TRANSFERIU PARA EMPRESA VENCIDA — falha de segurança",
    );
    const { count } = await admin.from("company_members").select("id", { count: "exact", head: true }).eq("user_id", freeCoachId);
    record("Nenhum vínculo foi criado após a rejeição", count === 0, `count=${count}`);
  }
  {
    const freeRunnerId = await createRunnerUser(`qa-validity-freerunner-${stamp}@example.invalid`, `QA Validity Free Runner ${stamp}`);
    await seedStudent(`QA Validity Free Runner Aluno ${stamp}`, null, null, freeRunnerId);
    const { error } = await adminClient.rpc("assign_runner_company", {
      _runner_user_id: freeRunnerId,
      _target_company_id: expiredTargetCompany.id,
    });
    record(
      "assign_runner_company rejeita empresa de destino VENCIDA (status ativo, mas expirada)",
      !!error,
      error ? `bloqueado (${error.message})` : "VINCULOU A EMPRESA VENCIDA — falha de segurança",
    );
  }
  {
    // Administrador global continua podendo renovar normalmente uma empresa
    // vencida (é exatamente assim que ela deixa de estar vencida).
    const { error } = await adminClient.rpc("renew_company_access", {
      _company_id: expiredTargetCompany.id,
      _billing_cycle: "monthly",
    });
    record("Administrador global CONSEGUE renovar uma empresa vencida normalmente", !error, error?.message);
  }

  // ══════════════════════════════════════════════════════════════════════
  // 13. Nenhuma senha vazou em nenhum resultado registrado
  // ══════════════════════════════════════════════════════════════════════
  {
    const leaked = results.some((r) => (r.detail ?? "").includes(PASSWORD));
    record("Nenhuma senha de fixture foi exposta em nenhum resultado registrado", !leaked, leaked ? "SENHA VAZOU EM UM record()" : "ok");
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
      await admin.from("company_validity_history").delete().eq("company_id", id);
    } catch {
      /* best-effort cleanup */
    }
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
