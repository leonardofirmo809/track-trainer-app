/**
 * Verification for the coach approval/provisioning flow:
 * provision_approved_coach_database, check_coach_provisioning_db and
 * audit_coach_provisioning_db RPCs. Creates throwaway users/applications/
 * companies, exercises the RPCs through the REAL anon client signed in as
 * an admin (so has_role()/auth.uid() checks actually apply), and cleans up
 * everything it created, even on failure. Mirrors the safety guards and
 * structure of verify-coach-transfer-rls.mjs / verify-company-plan-rls.mjs.
 *
 * A few fixtures (an already-expired company, a structurally-inconsistent
 * company_members row) need to bypass the companies write-guard triggers
 * on purpose — those triggers reject ANY write to plan/billing_cycle/
 * expires_at outside the RPCs' own authorized window, even for the
 * service role, by design (see 20260810120000_add_company_validity.sql).
 * There is no legitimate way to create those fixtures through
 * PostgREST/supabase-js, so this script shells out to `psql` inside the
 * local Supabase Postgres container for FIXTURE SETUP ONLY — every actual
 * assertion still goes through the real RPC via supabase-js, same as
 * every other script in this directory.
 *
 * Requires (never hardcode — read from env):
 *   SUPABASE_URL                (must be http://127.0.0.1:* or http://localhost:*)
 *   SUPABASE_SERVICE_ROLE_KEY   (setup/teardown/raw-SQL fixtures only — never used for assertions)
 *   SUPABASE_PUBLISHABLE_KEY    (anon key — used for the actual RLS/RPC-scoped calls)
 *
 * Run (PowerShell, against `npx supabase status`'s local API_URL):
 *   $env:SUPABASE_URL="http://127.0.0.1:54321"
 *   $env:SUPABASE_SERVICE_ROLE_KEY="<local service_role key>"
 *   $env:SUPABASE_PUBLISHABLE_KEY="<local publishable/anon key>"
 *   $env:ALLOW_RLS_WRITE_TESTS="true"
 *   node scripts/verify-coach-provisioning-rls.mjs
 */
import { createClient } from "@supabase/supabase-js";
import { execFileSync } from "node:child_process";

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
const PASSWORD = "verify-provisioning-" + crypto.randomUUID();
const results = [];
const cleanup = { userIds: [], companyIds: [] };

function record(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
}

// Fixture-only escape hatch — bypasses the companies write-guard triggers
// on purpose. Resolves the local db container dynamically (never
// hardcodes a project-specific container id).
let dbContainer;
function rawSql(sql) {
  if (!dbContainer) {
    const out = execFileSync("docker", ["ps", "--filter", "name=^supabase_db_eyivvedcwecrgpuijoyy$", "--format", "{{.Names}}"], { encoding: "utf8" });
    dbContainer = out.trim().split("\n")[0];
    if (!dbContainer) throw new Error("Could not find local supabase_db_* container — is `supabase start` running?");
  }
  return execFileSync("docker", ["exec", dbContainer, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-c", sql], {
    encoding: "utf8",
  });
}

async function createCoachApplicant(email, fullName, { emailConfirmed = false } = {}) {
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: emailConfirmed,
    user_metadata: { signup_type: "coach_application", full_name: fullName, phone: "11999999999" },
  });
  if (error) throw new Error(`createCoachApplicant(${email}): ${error.message}`);
  cleanup.userIds.push(data.user.id);
  return data.user.id;
}

async function createAdminUser(email, fullName) {
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { created_by_admin: true, full_name: fullName },
  });
  if (error) throw new Error(`createAdminUser(${email}): ${error.message}`);
  cleanup.userIds.push(data.user.id);
  await admin.from("user_roles").insert({ user_id: data.user.id, role: "admin" });
  return data.user.id;
}

async function signIn(email) {
  const client = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await client.auth.signInWithPassword({ email, password: PASSWORD });
  if (error) throw new Error(`signIn(${email}): ${error.message}`);
  return client;
}

async function getApplicationByUser(userId) {
  const { data } = await admin.from("coach_applications").select("*").eq("user_id", userId).single();
  return data;
}

async function main() {
  const stamp = Date.now();
  const adminEmail = `qa-provisioning-admin-${stamp}@example.invalid`;
  await createAdminUser(adminEmail, `QA Provisioning Admin ${stamp}`);
  const adminClient = await signIn(adminEmail);

  // ── 0. Segurança: não-admin não pode chamar nenhuma das 3 RPCs ──────────
  {
    const nonAdminEmail = `qa-provisioning-nonadmin-${stamp}@example.invalid`;
    const nonAdminId = await createCoachApplicant(nonAdminEmail, `QA NonAdmin ${stamp}`, { emailConfirmed: true });
    const nonAdminClient = await signIn(nonAdminEmail);
    const { error: e1 } = await nonAdminClient.rpc("provision_approved_coach_database", { _user_id: nonAdminId });
    record("Não-admin NÃO consegue chamar provision_approved_coach_database", !!e1, e1?.message);
    const { error: e2 } = await nonAdminClient.rpc("check_coach_provisioning_db", { _user_id: nonAdminId });
    record("Não-admin NÃO consegue chamar check_coach_provisioning_db", !!e2, e2?.message);
    const { error: e3 } = await nonAdminClient.rpc("audit_coach_provisioning_db");
    record("Não-admin NÃO consegue chamar audit_coach_provisioning_db", !!e3, e3?.message);
  }

  // ── 1. Coach novo, e-mail NÃO confirmado: candidatura -> aprovação completa ──
  {
    const email = `qa-provisioning-new-unconfirmed-${stamp}@example.invalid`;
    const userId = await createCoachApplicant(email, `QA New Unconfirmed ${stamp}`, { emailConfirmed: false });
    const app = await getApplicationByUser(userId);
    record("Candidatura criada pelo trigger, status pending", app?.status === "pending", JSON.stringify(app));

    const { data, error } = await adminClient
      .rpc("provision_approved_coach_database", {
        _application_id: app.id, _company_name: `QA New Unconfirmed Empresa ${stamp}`, _plan: "basico", _billing_cycle: "monthly",
      })
      .single();
    record(
      "provision_approved_coach_database: cria profile? não (já existe via trigger), grava role, aprova candidatura, cria empresa",
      !error && data?.role_granted === true && data?.application_approved === true && data?.company_created === true && !!data?.company_id,
      JSON.stringify({ error: error?.message, data }),
    );
    if (data?.company_id) cleanup.companyIds.push(data.company_id);

    const { data: authUserBefore } = await admin.auth.admin.getUserById(userId);
    record("E-mail continua NÃO confirmado (a RPC de banco nunca toca Auth)", !authUserBefore.user.email_confirmed_at, "");

    const { data: findingsBeforeEmail } = await adminClient.rpc("check_coach_provisioning_db", { _user_id: userId });
    record("check_coach_provisioning_db: nenhum achado de BANCO (confirmação de e-mail não é achado desta função)", (findingsBeforeEmail ?? []).length === 0, JSON.stringify(findingsBeforeEmail));

    const { error: confirmErr } = await admin.auth.admin.updateUserById(userId, { email_confirm: true });
    record("Confirmação de e-mail via Admin API tem sucesso", !confirmErr, confirmErr?.message);
    const { data: authUserAfter } = await admin.auth.admin.getUserById(userId);
    record("E-mail agora confirmado", !!authUserAfter.user.email_confirmed_at, "");
  }

  // ── 2. Coach novo, e-mail JÁ confirmado ──────────────────────────────────
  let coach2Id, coach2CompanyId;
  {
    const email = `qa-provisioning-new-confirmed-${stamp}@example.invalid`;
    coach2Id = await createCoachApplicant(email, `QA New Confirmed ${stamp}`, { emailConfirmed: true });
    const app = await getApplicationByUser(coach2Id);
    const { data, error } = await adminClient
      .rpc("provision_approved_coach_database", { _application_id: app.id, _company_name: `QA New Confirmed Empresa ${stamp}`, _plan: "completo", _billing_cycle: "annual" })
      .single();
    record("Coach com e-mail já confirmado: provisionamento de banco funciona normalmente", !error && !!data?.company_id, error?.message);
    coach2CompanyId = data?.company_id;
    if (coach2CompanyId) cleanup.companyIds.push(coach2CompanyId);
    const { data: findings } = await adminClient.rpc("check_coach_provisioning_db", { _user_id: coach2Id });
    record("check_coach_provisioning_db: nenhum achado (totalmente provisionado, e-mail já confirmado)", (findings ?? []).length === 0, JSON.stringify(findings));
  }

  // ── 3. Retry idempotente: reexecutar a MESMA aprovação não duplica nada ──
  {
    const { data: retryData, error: retryErr } = await adminClient
      .rpc("provision_approved_coach_database", {
        _user_id: coach2Id, _company_name: "NOME DIFERENTE — deve ser ignorado", _plan: "basico", _billing_cycle: "monthly",
      })
      .single();
    record(
      "Retry: sucesso, sem erro, mesma company_id (não cria outra)",
      !retryErr && retryData?.company_id === coach2CompanyId && retryData?.company_created === false,
      JSON.stringify({ error: retryErr?.message, retryData }),
    );
    const { data: company } = await admin.from("companies").select("name, plan, billing_cycle").eq("id", coach2CompanyId).single();
    record(
      "Retry NÃO sobrescreveu nome/plano/ciclo da empresa existente (continua completo/annual, nome original)",
      company?.plan === "completo" && company?.billing_cycle === "annual" && company?.name === `QA New Confirmed Empresa ${stamp}`,
      JSON.stringify(company),
    );
    const { count: memberCount } = await admin.from("company_members").select("id", { count: "exact", head: true }).eq("user_id", coach2Id);
    record("Retry não duplicou company_members", memberCount === 1, `count=${memberCount}`);
    const { count: planHistCount } = await admin.from("company_plan_history").select("id", { count: "exact", head: true }).eq("company_id", coach2CompanyId);
    const { count: validityHistCount } = await admin.from("company_validity_history").select("id", { count: "exact", head: true }).eq("company_id", coach2CompanyId);
    record("Retry não duplicou company_plan_history nem company_validity_history", planHistCount === 1 && validityHistCount === 1, `plan=${planHistCount} validity=${validityHistCount}`);
    const { count: roleCount } = await admin.from("user_roles").select("user_id", { count: "exact", head: true }).eq("user_id", coach2Id).eq("role", "coach");
    record("Retry não duplicou user_roles", roleCount === 1, `count=${roleCount}`);
  }

  // ── 4. RPC executada após application já approved: reviewed_by/at preservados ──
  {
    const before = await getApplicationByUser(coach2Id);
    await new Promise((r) => setTimeout(r, 10));
    await adminClient.rpc("provision_approved_coach_database", { _user_id: coach2Id }).single();
    const after = await getApplicationByUser(coach2Id);
    record(
      "Reexecução sobre candidatura já approved NÃO reescreve reviewed_by/reviewed_at",
      after.status === "approved" && after.reviewed_by === before.reviewed_by && after.reviewed_at === before.reviewed_at,
      JSON.stringify({ before, after }),
    );
  }

  // ── 5. Coach parcialmente provisionado: profile+role existem, empresa não ──
  {
    const email = `qa-provisioning-partial-${stamp}@example.invalid`;
    const userId = await createCoachApplicant(email, `QA Partial ${stamp}`, { emailConfirmed: true });
    const app = await getApplicationByUser(userId);
    // Simula um provisionamento que já tinha ido até role+candidatura
    // aprovada ANTES desta RPC transacional existir (estado legado que a
    // RPC precisa reconhecer e completar, não recriar do zero).
    await admin.from("user_roles").insert({ user_id: userId, role: "coach" });
    await admin.from("coach_applications").update({ status: "approved", reviewed_by: null, reviewed_at: new Date().toISOString() }).eq("id", app.id);

    const { data, error } = await adminClient
      .rpc("provision_approved_coach_database", { _application_id: app.id, _company_name: `QA Partial Empresa ${stamp}`, _plan: "basico", _billing_cycle: "quarterly" })
      .single();
    record(
      "Coach parcialmente provisionado: RPC completa só o que falta (role_granted=false, application_approved=false, company_created=true)",
      !error && data?.role_granted === false && data?.application_approved === false && data?.company_created === true,
      JSON.stringify({ error: error?.message, data }),
    );
    if (data?.company_id) cleanup.companyIds.push(data.company_id);
  }

  // ── 6. Coach totalmente provisionado: chamada é no-op nas escritas ───────
  // (coberto por #3/#4 acima, que já validam retry total sobre um coach
  // 100% provisionado — sem repetir aqui.)

  // ── 7. Duas aprovações concorrentes do MESMO application_id ──────────────
  {
    const email = `qa-provisioning-concurrent-app-${stamp}@example.invalid`;
    const userId = await createCoachApplicant(email, `QA Concurrent App ${stamp}`, { emailConfirmed: true });
    const app = await getApplicationByUser(userId);
    const call = () =>
      adminClient
        .rpc("provision_approved_coach_database", { _application_id: app.id, _company_name: `QA Concurrent App Empresa ${stamp}`, _plan: "basico", _billing_cycle: "monthly" })
        .single();
    const [r1, r2] = await Promise.all([call(), call()]);
    record("Duas aprovações concorrentes do mesmo application_id: ambas retornam sucesso", !r1.error && !r2.error, JSON.stringify({ e1: r1.error?.message, e2: r2.error?.message }));
    record("Duas aprovações concorrentes: mesma company_id nas duas respostas", r1.data?.company_id === r2.data?.company_id, JSON.stringify({ c1: r1.data?.company_id, c2: r2.data?.company_id }));
    if (r1.data?.company_id) cleanup.companyIds.push(r1.data.company_id);
    const { count: companiesForUser } = await admin.from("companies").select("id", { count: "exact", head: true }).eq("created_by", userId);
    record("Nenhuma empresa duplicada por concorrência (exatamente 1 criada por este usuário)", companiesForUser === 1, `count=${companiesForUser}`);
    const { count: memberCount } = await admin.from("company_members").select("id", { count: "exact", head: true }).eq("user_id", userId);
    record("Nenhum company_members duplicado por concorrência", memberCount === 1, `count=${memberCount}`);
  }

  // ── 8. Duas chamadas concorrentes do MESMO user_id sem application_id ────
  // (cobre o advisory lock, que serializa mesmo sem FOR UPDATE compartilhado)
  {
    const email = `qa-provisioning-concurrent-user-${stamp}@example.invalid`;
    const userId = await createCoachApplicant(email, `QA Concurrent User ${stamp}`, { emailConfirmed: true });
    await getApplicationByUser(userId); // garante que o trigger já rodou
    const call = () =>
      adminClient
        .rpc("provision_approved_coach_database", { _user_id: userId, _company_name: `QA Concurrent User Empresa ${stamp}`, _plan: "completo", _billing_cycle: "semiannual" })
        .single();
    const [r1, r2] = await Promise.all([call(), call()]);
    record("Duas chamadas concorrentes por user_id (sem application_id compartilhada): ambas sucesso", !r1.error && !r2.error, JSON.stringify({ e1: r1.error?.message, e2: r2.error?.message }));
    if (r1.data?.company_id) cleanup.companyIds.push(r1.data.company_id);
    const { count: companiesForUser } = await admin.from("companies").select("id", { count: "exact", head: true }).eq("created_by", userId);
    record("Advisory lock por user_id evita empresa duplicada mesmo sem application_id em comum", companiesForUser === 1, `count=${companiesForUser}`);
  }

  // ── 9. company_members inconsistente: role != owner ──────────────────────
  {
    const email = `qa-provisioning-badrole-${stamp}@example.invalid`;
    const userId = await createCoachApplicant(email, `QA BadRole ${stamp}`, { emailConfirmed: true });
    await admin.from("user_roles").insert({ user_id: userId, role: "coach" });
    const { data: someCompany } = await adminClient
      .rpc("create_company_with_plan", { _name: `QA BadRole Empresa ${stamp}`, _slug: null, _plan: "basico", _billing_cycle: "monthly" })
      .single();
    cleanup.companyIds.push(someCompany.id);
    await admin.from("company_members").insert({ company_id: someCompany.id, user_id: userId, role: "coach", can_manage_students: false, can_manage_training: true });

    const { error } = await adminClient.rpc("provision_approved_coach_database", { _user_id: userId }).single();
    record("Membership com role != owner: RPC retorna erro estrutural, NÃO corrige sozinha", !!error && error.code === "P0002", error ? `${error.code}: ${error.message}` : "SEM ERRO — falha de segurança/integridade");

    const { data: findings } = await adminClient.rpc("check_coach_provisioning_db", { _user_id: userId });
    record(
      "check_coach_provisioning_db relata membership_role_not_owner",
      (findings ?? []).some((f) => f.finding_code === "membership_role_not_owner"),
      JSON.stringify(findings),
    );
  }

  // ── 10. company_members aponta para empresa inexistente ──────────────────
  {
    const email = `qa-provisioning-orphan-${stamp}@example.invalid`;
    const userId = await createCoachApplicant(email, `QA Orphan ${stamp}`, { emailConfirmed: true });
    await admin.from("user_roles").insert({ user_id: userId, role: "coach" });
    // Precisa de raw SQL: a FK companies_id em company_members impediria um
    // INSERT normal apontando para um id inexistente — este cenário simula
    // uma órfã real via session_replication_role=replica (desliga a
    // checagem de FK só para esta sessão psql), o que só é possível via
    // conexão direta (nunca através de PostgREST/RLS, e nunca afetaria a
    // conexão usada pelo admin.from() do supabase-js, que é outra sessão).
    rawSql(
      `SET session_replication_role = replica; ` +
        `INSERT INTO public.company_members (company_id, user_id, role, can_manage_students, can_manage_training) ` +
        `VALUES ('00000000-0000-0000-0000-000000000000', '${userId}', 'owner', true, true); ` +
        `SET session_replication_role = DEFAULT;`,
    );
    const { data: findings } = await adminClient.rpc("check_coach_provisioning_db", { _user_id: userId });
    record("check_coach_provisioning_db relata company_not_found para vínculo órfão", (findings ?? []).some((f) => f.finding_code === "company_not_found"), JSON.stringify(findings));
    await admin.from("company_members").delete().eq("user_id", userId);
  }

  // ── 11. UNIQUE INDEX: segunda linha em company_members para o mesmo user_id é rejeitada ──
  {
    const email = `qa-provisioning-uniqueidx-${stamp}@example.invalid`;
    const userId = await createCoachApplicant(email, `QA UniqueIdx ${stamp}`, { emailConfirmed: true });
    const { data: c1 } = await adminClient.rpc("create_company_with_plan", { _name: `QA UniqueIdx A ${stamp}`, _slug: null, _plan: "basico", _billing_cycle: "monthly" }).single();
    const { data: c2 } = await adminClient.rpc("create_company_with_plan", { _name: `QA UniqueIdx B ${stamp}`, _slug: null, _plan: "basico", _billing_cycle: "monthly" }).single();
    cleanup.companyIds.push(c1.id, c2.id);
    await admin.from("company_members").insert({ company_id: c1.id, user_id: userId, role: "owner", can_manage_students: true, can_manage_training: true });
    const { error } = await admin.from("company_members").insert({ company_id: c2.id, user_id: userId, role: "owner", can_manage_students: true, can_manage_training: true });
    record("company_members_user_id_unique rejeita um segundo vínculo para o mesmo usuário", !!error, error?.message ?? "SEGUNDO VÍNCULO ACEITO — constraint não está ativa");
  }

  // ── 12. Empresa existente mas VENCIDA: não é erro de provisionamento ─────
  {
    const email = `qa-provisioning-expired-${stamp}@example.invalid`;
    const userId = await createCoachApplicant(email, `QA Expired ${stamp}`, { emailConfirmed: true });
    const app = await getApplicationByUser(userId);
    const { data, error } = await adminClient
      .rpc("provision_approved_coach_database", { _application_id: app.id, _company_name: `QA Expired Empresa ${stamp}`, _plan: "basico", _billing_cycle: "monthly" })
      .single();
    if (data?.company_id) cleanup.companyIds.push(data.company_id);
    record("Setup empresa vencida: provisionamento inicial ok", !error, error?.message);

    // Vence a empresa via raw SQL (bypass deliberado do trigger de guarda —
    // não existe via PostgREST/RPC nenhuma forma de definir um vencimento
    // no passado, por desenho).
    rawSql(
      `SELECT set_config('app.company_validity_write_authorized','true',false); ` +
        `UPDATE public.companies SET expires_at = now() - interval '1 day' WHERE id = '${data.company_id}'; ` +
        `SELECT set_config('app.company_validity_write_authorized','false',false);`,
    );

    const { data: findings } = await adminClient.rpc("check_coach_provisioning_db", { _user_id: userId });
    record("Empresa vencida: check_coach_provisioning_db NÃO reporta nenhum achado estrutural (integridade != validade comercial)", (findings ?? []).length === 0, JSON.stringify(findings));

    const { data: accessActive } = await adminClient.rpc("company_access_active", { _company_id: data.company_id });
    record("company_access_active corretamente reporta false para a empresa vencida (access_status separado)", accessActive === false, `accessActive=${accessActive}`);

    const { error: retryErr } = await adminClient.rpc("provision_approved_coach_database", { _user_id: userId }).single();
    record("Reexecutar provisionamento sobre empresa vencida continua funcionando (não trata vencimento como bloqueio)", !retryErr, retryErr?.message);
  }

  // ── 13. Planos e ciclos de cobrança ───────────────────────────────────────
  for (const plan of ["basico", "completo"]) {
    const email = `qa-provisioning-plan-${plan}-${stamp}@example.invalid`;
    const userId = await createCoachApplicant(email, `QA Plan ${plan} ${stamp}`, { emailConfirmed: true });
    const app = await getApplicationByUser(userId);
    const { data, error } = await adminClient
      .rpc("provision_approved_coach_database", { _application_id: app.id, _company_name: `QA Plan ${plan} Empresa ${stamp}`, _plan: plan, _billing_cycle: "monthly" })
      .single();
    if (data?.company_id) cleanup.companyIds.push(data.company_id);
    const { data: company } = await admin.from("companies").select("plan").eq("id", data?.company_id).single();
    record(`Plano ${plan}: empresa criada com plan=${plan}`, !error && company?.plan === plan, JSON.stringify({ error: error?.message, company }));
  }

  const CYCLE_MONTHS = { monthly: 1, quarterly: 3, semiannual: 6, annual: 12 };
  for (const cycle of Object.keys(CYCLE_MONTHS)) {
    const email = `qa-provisioning-cycle-${cycle}-${stamp}@example.invalid`;
    const userId = await createCoachApplicant(email, `QA Cycle ${cycle} ${stamp}`, { emailConfirmed: true });
    const app = await getApplicationByUser(userId);
    const before = Date.now();
    const { data, error } = await adminClient
      .rpc("provision_approved_coach_database", { _application_id: app.id, _company_name: `QA Cycle ${cycle} Empresa ${stamp}`, _plan: "basico", _billing_cycle: cycle })
      .single();
    if (data?.company_id) cleanup.companyIds.push(data.company_id);
    const { data: company } = await admin.from("companies").select("billing_cycle, expires_at").eq("id", data?.company_id).single();
    const expectedMonths = CYCLE_MONTHS[cycle];
    const expiresAt = new Date(company?.expires_at).getTime();
    const expectedMin = before + expectedMonths * 27 * 24 * 3600 * 1000; // margem generosa (mês mais curto)
    const expectedMax = before + expectedMonths * 32 * 24 * 3600 * 1000;
    record(
      `Ciclo ${cycle}: billing_cycle correto e expires_at ~${expectedMonths} mês(es) à frente`,
      !error && company?.billing_cycle === cycle && expiresAt > expectedMin && expiresAt < expectedMax,
      JSON.stringify({ error: error?.message, company }),
    );
  }

  // ── 14. Profile ausente sem candidatura: erro estrutural, nunca inventa dado ──
  {
    // handle_new_user() sempre cria profile como parte de QUALQUER signup
    // bem-sucedido (runner, coach_application, ou legado/admin) — não há
    // combinação de metadata que resulte em "usuário criado, sem profile".
    // O cenário realista de "profile ausente" é um dado que sumiu DEPOIS
    // (limpeza manual, bug de migration, etc.), não a ausência do trigger
    // — por isso o fixture cria normalmente e então remove o profile.
    const { data: created } = await admin.auth.admin.createUser({
      email: `qa-provisioning-noprofile-${stamp}@example.invalid`, password: PASSWORD, email_confirm: true,
      user_metadata: { created_by_admin: true },
    });
    cleanup.userIds.push(created.user.id);
    await admin.from("profiles").delete().eq("id", created.user.id);
    const { data: profile } = await admin.from("profiles").select("id").eq("id", created.user.id).maybeSingle();
    record("Fixture: usuário sem profile e sem candidatura", !profile, JSON.stringify(profile));

    const { error } = await adminClient.rpc("provision_approved_coach_database", { _user_id: created.user.id, _company_name: "X", _plan: "basico", _billing_cycle: "monthly" }).single();
    record("Profile ausente sem fonte confiável: RPC retorna erro estrutural P0003, não inventa profile", !!error && error.code === "P0003", error ? `${error.code}: ${error.message}` : "CRIOU PROFILE SEM FONTE — não deveria");
    const { data: profileAfter } = await admin.from("profiles").select("id").eq("id", created.user.id).maybeSingle();
    record("Nenhum profile foi criado", !profileAfter, JSON.stringify(profileAfter));
  }

  // ── 15. audit_coach_provisioning_db: agrega achados de vários coaches ────
  {
    const { data: bulk, error } = await adminClient.rpc("audit_coach_provisioning_db");
    record("audit_coach_provisioning_db executa sem erro e retorna achados agregados", !error && Array.isArray(bulk), error?.message);
    record(
      "audit_coach_provisioning_db inclui o achado membership_role_not_owner do cenário #9",
      (bulk ?? []).some((f) => f.finding_code === "membership_role_not_owner"),
      `total findings=${(bulk ?? []).length}`,
    );
  }
}

async function teardown() {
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
