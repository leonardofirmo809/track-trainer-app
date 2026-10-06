/**
 * Company commercial-plan foundation verification for 8020Pace (Fase 1:
 * Plano Básico / Plano Completo — fundação + hardening de auditoria).
 *
 * Creates throwaway users and companies, then exercises the real
 * create_company_with_plan / update_company_plan RPCs, the
 * companies.plan / company_plan_history schema, and the audit-bypass guard
 * triggers (companies_plan_write_guard, company_plan_history_write_guard)
 * with the REAL anon client for every non-admin actor (so RLS, the RPCs' own
 * has_role() checks, and the trigger guards actually apply, exactly like the
 * browser) — mirrors the structure and safety guards of
 * verify-multitenant-rls.mjs. Cleans up everything it created, even on
 * failure.
 *
 * Requires (never hardcode these — read from env):
 *   SUPABASE_URL                (must be http://127.0.0.1:* or http://localhost:* — see guard below)
 *   SUPABASE_SERVICE_ROLE_KEY   (setup/teardown only — never used for assertions)
 *   SUPABASE_PUBLISHABLE_KEY    (anon key — used for the actual RLS/RPC-scoped calls)
 *
 * This script uses the SERVICE ROLE key to create and delete real rows
 * (companies/users/company_members/user_roles/company_plan_history)
 * wherever SUPABASE_URL points to. It refuses to run against anything that
 * isn't a local Supabase instance — see the guard below, which checks the
 * URL host directly (not just "not production"), since this script performs
 * many more writes than the production-ref blocklist alone should be
 * trusted to catch.
 *
 * Run (PowerShell, against `npx supabase status`'s local API_URL):
 *   $env:SUPABASE_URL="http://127.0.0.1:54321"
 *   $env:SUPABASE_SERVICE_ROLE_KEY="<local service_role key>"
 *   $env:SUPABASE_PUBLISHABLE_KEY="<local publishable/anon key>"
 *   $env:ALLOW_RLS_WRITE_TESTS="true"
 *   node scripts/verify-company-plan-rls.mjs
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

if (process.env.ALLOW_RLS_WRITE_TESTS !== "true") {
  console.error(
    "Refusing to run: this script performs real writes/deletes with the " +
      "service role key (companies, users, company_members, user_roles, " +
      "company_plan_history).\n" +
      "Set ALLOW_RLS_WRITE_TESTS=true explicitly to confirm SUPABASE_URL " +
      `points to a local Supabase project you intend to test.\n` +
      `Current SUPABASE_URL: ${SUPABASE_URL}`,
  );
  process.exit(1);
}

// Hard requirement for this script: only ever run against a local Supabase
// instance. Checks the actual host, not just "doesn't look like prod" — this
// is a stricter, positive allow-list, not a blocklist.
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

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const PASSWORD = "verify-plan-" + crypto.randomUUID();
const results = [];
const cleanup = { userIds: [], companyIds: [], studentIds: [] };

function record(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
}

async function createUser(email, fullName) {
  // user_metadata.created_by_admin=true is required: handle_new_user()
  // rejects any signup without a matching pending coach_invites row unless
  // this flag is set (self-service signup is invite-only). Without an
  // explicit signup_type, handle_new_user() always grants this user
  // app_role='coach' (the "admin-created coach" branch) — every fixture
  // created via this helper is a coach from the DB's point of view, which is
  // exactly what Fase 3 (backfill) exercises.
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
  // signup_type='runner' takes the OTHER branch of handle_new_user(): grants
  // app_role='runner' instead of 'coach', and never requires an invite.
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

async function main() {
  const stamp = Date.now();

  // ── Fixtures ──────────────────────────────────────────────────────────────
  const globalAdminId = await createUser(`qa-plan-admin-${stamp}@example.invalid`);
  const companyOwnerId = await createUser(`qa-plan-owner-${stamp}@example.invalid`);
  const companyAdminId = await createUser(`qa-plan-cadmin-${stamp}@example.invalid`);
  const companyCoachId = await createUser(`qa-plan-coach-${stamp}@example.invalid`);
  const plainUserId = await createUser(`qa-plan-plain-${stamp}@example.invalid`);
  void plainUserId; // registered for cleanup only; referenced by email below

  await admin.from("user_roles").insert({ user_id: globalAdminId, role: "admin" });

  // Starting company, seeded directly with the service role (bypasses the
  // triggers — service role writes still fire triggers in Postgres, so this
  // seed insert must ALSO go through as an "INSERT", which the
  // companies_plan_write_guard trigger would normally reject... except the
  // service role write here happens with the guard flag unset, so it WOULD
  // be rejected too, by design (this proves the guard has no service-role
  // backdoor). To seed fixtures we therefore call create_company_with_plan
  // itself, exactly like a real caller would.
  const adminClient = await signIn(`qa-plan-admin-${stamp}@example.invalid`);
  const { data: seedCompany, error: seedErr } = await adminClient
    .rpc("create_company_with_plan", { _name: `QA Plan Co ${stamp}`, _slug: null, _plan: "basico", _billing_cycle: "annual" })
    .single();
  if (seedErr) throw new Error(`seed company creation via RPC: ${seedErr.message}`);
  cleanup.companyIds.push(seedCompany.id);

  // companyOwner/companyAdmin/companyCoach are members of this company with
  // the three company_role values — exactly the actors the business rules
  // say must never be able to touch the company's own plan, despite two of
  // them (owner/admin) having full "admin" rights *within* the company
  // (company_role, not app_role).
  await admin.from("company_members").insert([
    { company_id: seedCompany.id, user_id: companyOwnerId, role: "owner" },
    { company_id: seedCompany.id, user_id: companyAdminId, role: "admin" },
    { company_id: seedCompany.id, user_id: companyCoachId, role: "coach" },
  ]);

  // ── 1. Schema: NOT NULL, no DEFAULT ─────────────────────────────────────────
  {
    const { error } = await admin.from("companies").insert({ name: `QA Plan NoPlan ${stamp}` });
    record(
      "INSERT em companies sem `plan` falha (NOT NULL, sem DEFAULT)",
      !!error,
      error ? `bloqueado (${error.code ?? error.message})` : "INSERIU SEM ERRO — coluna aceitou NULL/DEFAULT",
    );
  }

  // ── 2. Criação sem plano falha também no nível da RPC (sem DEFAULT para _plan) ──
  {
    const { error } = await adminClient.rpc("create_company_with_plan", {
      _name: `QA Plan RpcNoPlan ${stamp}`,
      _slug: null,
      _billing_cycle: "annual",
    });
    record(
      "RPC create_company_with_plan sem `_plan` falha (sem DEFAULT no parâmetro)",
      !!error,
      error ? `bloqueado (${error.message})` : "CRIOU SEM ERRO — RPC aceitou chamada sem _plan",
    );
  }

  // ── 3. Schema: valor fora do enum falha (tabela e RPC) ───────────────────────
  {
    const { error } = await admin.from("companies").insert({ name: `QA Plan BadEnum ${stamp}`, plan: "premium" });
    record(
      "INSERT em companies com plan fora do enum falha",
      !!error,
      error ? `bloqueado (${error.code ?? error.message})` : "INSERIU SEM ERRO — enum não validado",
    );
  }
  {
    const { error } = await adminClient.rpc("create_company_with_plan", {
      _name: `QA Plan RpcBadEnum ${stamp}`,
      _slug: null,
      _plan: "premium",
      _billing_cycle: "annual",
    });
    record(
      "RPC create_company_with_plan com _plan fora do enum falha",
      !!error,
      error ? `bloqueado (${error.message})` : "CRIOU SEM ERRO — enum não validado pela RPC",
    );
  }

  // ── 4. create_company_with_plan: chamada anônima falha ──────────────────────
  {
    const { error } = await anonClient().rpc("create_company_with_plan", {
      _name: `QA Plan AnonCreate ${stamp}`,
      _slug: null,
      _plan: "completo",
      _billing_cycle: "annual",
    });
    record(
      "Chamada ANÔNIMA a create_company_with_plan falha",
      !!error,
      error ? `bloqueado (${error.message})` : "CRIOU EMPRESA ANONIMAMENTE — falha de segurança crítica",
    );
  }

  // ── 5. create_company_with_plan: usuário comum, owner e admin de empresa não criam ──
  for (const [label, email] of [
    ["Usuário comum (sem nenhum papel)", `qa-plan-plain-${stamp}@example.invalid`],
    ["Owner de empresa (company_role, não é admin global)", `qa-plan-owner-${stamp}@example.invalid`],
    ["Admin de empresa (company_role, não é admin global)", `qa-plan-cadmin-${stamp}@example.invalid`],
  ]) {
    const client = await signIn(email);
    const { error } = await client.rpc("create_company_with_plan", {
      _name: `QA Plan Illicit ${label} ${stamp}`,
      _slug: null,
      _plan: "completo",
      _billing_cycle: "annual",
    });
    record(
      `${label} NÃO consegue chamar create_company_with_plan`,
      !!error,
      error ? `bloqueado (${error.message})` : "CRIOU EMPRESA SEM SER ADMIN GLOBAL — falha de segurança",
    );
  }

  // ── 6. create_company_with_plan: admin global cria com Básico e Completo ────
  let createdBasicoId = null;
  {
    const { data, error } = await adminClient
      .rpc("create_company_with_plan", { _name: `QA Plan Basico ${stamp}`, _slug: null, _plan: "basico", _billing_cycle: "annual" })
      .single();
    record("Admin global cria empresa com Plano Básico", !error && data?.plan === "basico", error?.message);
    if (data?.id) {
      createdBasicoId = data.id;
      cleanup.companyIds.push(data.id);
    }
  }
  let createdCompletoId = null;
  {
    const { data, error } = await adminClient
      .rpc("create_company_with_plan", { _name: `QA Plan Completo ${stamp}`, _slug: null, _plan: "completo", _billing_cycle: "annual" })
      .single();
    record("Admin global cria empresa com Plano Completo", !error && data?.plan === "completo", error?.message);
    if (data?.id) {
      createdCompletoId = data.id;
      cleanup.companyIds.push(data.id);
    }
  }
  void createdCompletoId;

  // ── 7. Criação grava histórico inicial (plano anterior, novo, responsável, origem) ──
  if (createdBasicoId) {
    const { data: history } = await admin
      .from("company_plan_history")
      .select("previous_plan, new_plan, origin, changed_by, reason")
      .eq("company_id", createdBasicoId);
    const row = (history ?? [])[0];
    record(
      "Criação grava exatamente 1 linha de histórico (previous_plan=NULL, new_plan, changed_by, origin=company_creation)",
      (history ?? []).length === 1 &&
        row?.previous_plan === null &&
        row?.new_plan === "basico" &&
        row?.origin === "company_creation" &&
        row?.changed_by === globalAdminId,
      JSON.stringify(row),
    );
  }

  // ── 8. update_company_plan: usuário comum, owner, admin de empresa, coach e
  //      anon não alteram plano (via RPC) ─────────────────────────────────────
  for (const [label, emailOrNull] of [
    ["Usuário comum", `qa-plan-plain-${stamp}@example.invalid`],
    ["Owner de empresa", `qa-plan-owner-${stamp}@example.invalid`],
    ["Admin de empresa (company_role)", `qa-plan-cadmin-${stamp}@example.invalid`],
    ["Coach de empresa", `qa-plan-coach-${stamp}@example.invalid`],
    ["Anônimo", null],
  ]) {
    const client = emailOrNull ? await signIn(emailOrNull) : anonClient();
    const { error } = await client.rpc("update_company_plan", {
      _company_id: seedCompany.id,
      _new_plan: "completo",
    });
    record(
      `${label} NÃO consegue chamar update_company_plan`,
      !!error,
      error ? `bloqueado (${error.message})` : `${label} ALTEROU O PLANO — falha de segurança crítica`,
    );
  }

  // ── 9. Update direto de companies.plan falha até para admin global (o bypass
  //      de auditoria original — este é o teste mais importante desta etapa) ──
  {
    const { error } = await adminClient.from("companies").update({ plan: "completo" }).eq("id", seedCompany.id);
    record(
      "Admin global NÃO consegue fazer UPDATE direto em companies.plan (trigger bloqueia mesmo com RLS permitindo)",
      !!error,
      error
        ? `bloqueado (${error.code ?? error.message})`
        : "ADMIN GLOBAL ALTEROU companies.plan DIRETAMENTE — bypass de auditoria não corrigido",
    );
  }
  {
    const { error } = await adminClient.from("companies").insert({ name: `QA Plan DirectInsert ${stamp}`, plan: "completo" });
    record(
      "Admin global NÃO consegue fazer INSERT direto em companies com plan definido (trigger bloqueia)",
      !!error,
      error ? `bloqueado (${error.code ?? error.message})` : "ADMIN GLOBAL CRIOU EMPRESA VIA INSERT DIRETO — bypass não corrigido",
    );
  }
  // Owner also blocked via direct UPDATE — but by a DIFFERENT mechanism than
  // the trigger above: owner has no UPDATE policy at all on companies (RLS
  // has_role check never even passes has_role for a company-role owner), so
  // Postgres RLS silently matches ZERO rows for the UPDATE — it succeeds
  // with no error and no rows affected, it does NOT raise an exception. The
  // trigger never even gets a chance to fire because RLS filtered the row
  // out first. What actually matters is that the plan value never changes —
  // checking for `error` alone would be the wrong assertion here.
  {
    const ownerClient = await signIn(`qa-plan-owner-${stamp}@example.invalid`);
    const { error } = await ownerClient.from("companies").update({ plan: "completo" }).eq("id", seedCompany.id);
    const { data: verify } = await admin.from("companies").select("plan").eq("id", seedCompany.id).single();
    record(
      "Owner da própria empresa NÃO consegue fazer UPDATE direto em companies.plan (RLS filtra a linha)",
      verify?.plan !== "completo",
      error
        ? `bloqueado com erro (${error.code ?? error.message})`
        : `sem erro, mas plano permanece "${verify?.plan}" (RLS não expôs a linha para UPDATE)`,
    );
  }

  // ── 10. Update normal de nome, slug e status continua funcionando (mesmo
  //       trigger não deve afetar colunas que não sejam plan) ─────────────────
  {
    const newName = `QA Plan Co Renamed ${stamp}`;
    const { data, error } = await adminClient
      .from("companies")
      .update({ name: newName, status: "inactive" })
      .eq("id", seedCompany.id)
      .select("name, status, plan")
      .single();
    record(
      "Admin global CONSEGUE atualizar name/status diretamente (trigger não interfere fora de `plan`)",
      !error && data?.name === newName && data?.status === "inactive" && data?.plan === "basico",
      error ? error.message : JSON.stringify(data),
    );
    // revert status for the rest of the test run (company must stay "active"
    // for the company_plan_allows-style membership checks used elsewhere)
    await admin.from("companies").update({ status: "active" }).eq("id", seedCompany.id);
  }

  // ── 11. Admin global faz upgrade básico -> completo pela RPC; histórico correto ──
  {
    const { data, error } = await adminClient
      .rpc("update_company_plan", { _company_id: seedCompany.id, _new_plan: "completo", _reason: "Upgrade QA" })
      .single();
    record("Admin global faz upgrade básico -> completo (RPC)", !error && data?.plan === "completo", error?.message);

    const { data: history } = await admin
      .from("company_plan_history")
      .select("previous_plan, new_plan, origin, reason, changed_by")
      .eq("company_id", seedCompany.id)
      .order("created_at", { ascending: false })
      .limit(1);
    const row = (history ?? [])[0];
    record(
      "Alteração grava previous_plan/new_plan corretos, origin=manual, reason preenchido, changed_by correto",
      row?.previous_plan === "basico" &&
        row?.new_plan === "completo" &&
        row?.origin === "manual" &&
        row?.reason === "Upgrade QA" &&
        row?.changed_by === globalAdminId,
      JSON.stringify(row),
    );
  }

  // ── 12. Downgrade pela RPC funciona; motivo pode ser nulo ────────────────────
  {
    const { error } = await adminClient.rpc("update_company_plan", { _company_id: seedCompany.id, _new_plan: "basico" });
    record("Admin global faz downgrade completo -> básico (RPC) sem motivo", !error, error?.message);

    const { data: history } = await admin
      .from("company_plan_history")
      .select("reason, previous_plan, new_plan")
      .eq("company_id", seedCompany.id)
      .order("created_at", { ascending: false })
      .limit(1);
    const row = (history ?? [])[0];
    record(
      "Histórico aceita reason=NULL e registra o downgrade completo->básico",
      row?.reason === null && row?.previous_plan === "completo" && row?.new_plan === "basico",
      JSON.stringify(row),
    );
  }

  // ── 13. Alteração para o mesmo plano é rejeitada ────────────────────────────
  {
    const { data: current } = await admin.from("companies").select("plan").eq("id", seedCompany.id).single();
    const { count: historyBefore } = await admin
      .from("company_plan_history")
      .select("id", { count: "exact", head: true })
      .eq("company_id", seedCompany.id);

    const { error } = await adminClient.rpc("update_company_plan", { _company_id: seedCompany.id, _new_plan: current.plan });
    record(
      "update_company_plan para o MESMO plano já vigente é rejeitado",
      !!error,
      error ? `bloqueado (${error.message})` : "ACEITOU ALTERAÇÃO PARA O MESMO PLANO — regra de negócio violada",
    );

    // ── 14. Atomicidade (proxy): chamada rejeitada não altera companies.plan
    //       nem grava histórico órfão. A garantia real de atomicidade vem de
    //       create_company_with_plan/update_company_plan serem uma única
    //       função PL/pgSQL == uma única transação implícita — não testável
    //       por fault injection a partir de um script black-box; isto é uma
    //       verificação de consistência do resultado observável.
    const { data: after } = await admin.from("companies").select("plan").eq("id", seedCompany.id).single();
    const { count: historyAfterCount } = await admin
      .from("company_plan_history")
      .select("id", { count: "exact", head: true })
      .eq("company_id", seedCompany.id);
    record(
      "Chamada rejeitada (mesmo plano) não altera companies.plan nem grava histórico (RPC e histórico atômicos)",
      after.plan === current.plan && historyAfterCount === historyBefore,
    );
  }

  // ── 15. Empresa inexistente falha ────────────────────────────────────────────
  {
    const { error } = await adminClient.rpc("update_company_plan", {
      _company_id: "00000000-0000-0000-0000-000000000000",
      _new_plan: "completo",
    });
    record("update_company_plan para empresa inexistente falha com erro claro", !!error, error?.message);
  }

  // ── 16. company_plan_history: somente admin global lê (RLS) ─────────────────
  for (const [label, emailOrNull] of [
    ["Owner de empresa", `qa-plan-owner-${stamp}@example.invalid`],
    ["Admin de empresa (company_role)", `qa-plan-cadmin-${stamp}@example.invalid`],
    ["Coach de empresa", `qa-plan-coach-${stamp}@example.invalid`],
    ["Usuário comum", `qa-plan-plain-${stamp}@example.invalid`],
    ["Anônimo", null],
  ]) {
    const client = emailOrNull ? await signIn(emailOrNull) : anonClient();
    const { data: rows, error } = await client.from("company_plan_history").select("id").eq("company_id", seedCompany.id);
    // Must be a clean, errorless empty result — RLS silently filtering rows,
    // not a grant-level failure that would return 0 rows for the wrong
    // reason (a permission-denied error would also make `rows` empty).
    record(
      `${label} NÃO lê company_plan_history (RLS, sem erro de permissão)`,
      !error && (rows ?? []).length === 0,
      error ? `error inesperado: ${error.message}` : `rows=${(rows ?? []).length}`,
    );
  }
  {
    const { data: rows, error } = await adminClient.from("company_plan_history").select("id").eq("company_id", seedCompany.id);
    record("Admin global LÊ company_plan_history", !error && (rows ?? []).length > 0, error?.message);
  }

  // ── 17a. Ninguém insere, edita ou apaga histórico diretamente via
  //         PostgREST — nem mesmo admin global autenticado. Para INSERT, a
  //         ausência de policy de WITH CHECK faz o Postgres levantar um erro
  //         real (RLS bloqueia a linha nova). Para UPDATE/DELETE, a ausência
  //         de policy de USING faz o Postgres simplesmente não encontrar
  //         nenhuma linha para a operação — sucesso "vazio", sem erro. Nos
  //         dois casos o dado no banco não muda, que é o que realmente
  //         importa aqui.
  {
    const { error } = await adminClient.from("company_plan_history").insert({
      company_id: seedCompany.id,
      previous_plan: "basico",
      new_plan: "completo",
      origin: "manual",
    });
    record(
      "Admin global (PostgREST) NÃO consegue INSERT direto em company_plan_history (RLS sem WITH CHECK)",
      !!error,
      error ? `bloqueado (${error.code ?? error.message})` : "ADMIN GLOBAL INSERIU HISTÓRICO DIRETAMENTE — falha crítica",
    );
  }
  {
    const { data: before } = await admin
      .from("company_plan_history")
      .select("id, reason")
      .eq("company_id", seedCompany.id)
      .limit(1)
      .single();

    const { error: updErr } = await adminClient.from("company_plan_history").update({ reason: "forjado" }).eq("id", before.id);
    const { data: afterUpd } = await admin.from("company_plan_history").select("reason").eq("id", before.id).single();
    record(
      "Admin global (PostgREST) NÃO consegue UPDATE direto em company_plan_history (RLS não expõe a linha)",
      afterUpd?.reason === before.reason,
      updErr
        ? `bloqueado com erro (${updErr.code ?? updErr.message})`
        : `sem erro, mas reason permanece "${afterUpd?.reason}" (RLS não expôs a linha)`,
    );

    const { error: delErr } = await adminClient.from("company_plan_history").delete().eq("id", before.id);
    const { data: afterDel } = await admin.from("company_plan_history").select("id").eq("id", before.id).maybeSingle();
    record(
      "Admin global (PostgREST) NÃO consegue DELETE direto em company_plan_history (RLS não expõe a linha)",
      !!afterDel,
      delErr
        ? `bloqueado com erro (${delErr.code ?? delErr.message})`
        : `sem erro, mas a linha ainda existe (RLS não expôs a linha)`,
    );
  }

  // ── 17b. A trava (trigger) é a segunda camada, independente de RLS: o
  //         service role IGNORA RLS totalmente, então só o trigger pode
  //         impedir uma escrita direta em company_plan_history fora da
  //         janela autorizada pelas RPCs. Este é o teste que prova que o
  //         trigger em si funciona, não só a RLS. ───────────────────────────
  {
    const { error } = await admin.from("company_plan_history").insert({
      company_id: seedCompany.id,
      previous_plan: "basico",
      new_plan: "completo",
      origin: "manual",
    });
    record(
      "Service role NÃO consegue INSERT direto em company_plan_history fora da RPC (trigger)",
      !!error,
      error ? `bloqueado (${error.code ?? error.message})` : "SERVICE ROLE INSERIU HISTÓRICO DIRETAMENTE — trigger não funciona",
    );
  }
  {
    const { data: anyRow } = await admin.from("company_plan_history").select("id").eq("company_id", seedCompany.id).limit(1).single();
    const { error } = await admin.from("company_plan_history").update({ reason: "forjado-service-role" }).eq("id", anyRow.id);
    record(
      "Service role NÃO consegue UPDATE direto em company_plan_history fora da RPC (trigger)",
      !!error,
      error ? `bloqueado (${error.code ?? error.message})` : "SERVICE ROLE EDITOU HISTÓRICO DIRETAMENTE — trigger não funciona",
    );
  }

  // ── 17c. O mesmo vale para companies.plan: prova de que o trigger (não só
  //         a RLS) protege até o service role, que ignora RLS. ─────────────
  {
    const { error } = await admin.from("companies").update({ plan: "completo" }).eq("id", seedCompany.id);
    record(
      "Service role NÃO consegue UPDATE direto em companies.plan fora da RPC (trigger)",
      !!error,
      error ? `bloqueado (${error.code ?? error.message})` : "SERVICE ROLE ALTEROU companies.plan DIRETAMENTE — trigger não funciona",
    );
  }

  // ── Fase 2: bloqueio de CRIAÇÃO de novas planilhas de 10/21/42km para
  //     empresas no Plano Básico (company_plan_allows_new_training_plan +
  //     policy RESTRICTIVE "company plan gates new training plan distance").
  //     seedCompany está em 'basico' neste ponto (teste 12 fez o downgrade).
  // ─────────────────────────────────────────────────────────────────────────

  // companyCoachId já é company_members(seedCompany, role='coach',
  // can_manage_training=true por default) desde a fixture inicial. Dá-se a
  // ele um aluno real dentro da empresa Básica.
  const coachClient = await signIn(`qa-plan-coach-${stamp}@example.invalid`);
  const { data: basicoStudent, error: basicoStudentErr } = await admin
    .from("students")
    .insert({ full_name: `QA Plan Aluno Básico ${stamp}`, coach_id: companyCoachId, company_id: seedCompany.id })
    .select("id")
    .single();
  if (basicoStudentErr) throw new Error(`seed basicoStudent: ${basicoStudentErr.message}`);
  cleanup.studentIds.push(basicoStudent.id);

  // ── 18. Empresa Básica: 5km cria, 10/21/42km bloqueados (INSERT direto,
  //        exatamente o que savePlanilhaNkmConfig faz no branch de criação) ──
  for (const [planType, shouldSucceed] of [
    ["5km", true],
    ["10km", false],
    ["21km", false],
    ["42km", false],
  ]) {
    const { data, error } = await coachClient
      .from("training_plans")
      .insert({ student_id: basicoStudent.id, coach_id: companyCoachId, plan_type: planType, payload: {} })
      .select("id");
    const succeeded = !error && (data ?? []).length === 1;
    record(
      `Empresa Básica: coach ${shouldSucceed ? "CONSEGUE" : "NÃO consegue"} criar planilha de ${planType}`,
      succeeded === shouldSucceed,
      error ? `bloqueado (${error.code ?? error.message})` : `sucesso, id=${data?.[0]?.id}`,
    );
  }

  // ── 19. Admin global cria qualquer distância mesmo com a empresa Básica
  //        (bypass no nível do banco, não só na camada TS). coach_id vai como
  //        o próprio admin (não companyCoachId): a policy PERMISSIVA "coach
  //        inserts own plans" já exige coach_id = auth.uid() — usar
  //        companyCoachId aqui testaria a policy errada (globalAdminId não é
  //        coach_id nem company_members de seedCompany, então nem chegaria a
  //        avaliar a policy RESTRICTIVE deste teste). Isto isola exatamente o
  //        bypass de admin dentro de company_plan_allows_new_training_plan. ──
  {
    const { data, error } = await adminClient
      .from("training_plans")
      .insert({ student_id: basicoStudent.id, coach_id: globalAdminId, plan_type: "21km", payload: {} })
      .select("id");
    record(
      "Empresa Básica: admin global CONSEGUE criar planilha de 21km diretamente",
      !error && (data ?? []).length === 1,
      error ? `bloqueado (${error.code ?? error.message})` : "ok",
    );
    // remove: não deve contar como o "plano real" do aluno para os testes seguintes
    if (data?.[0]?.id) await admin.from("training_plans").delete().eq("id", data[0].id);
  }

  // ── 20. Aluno SEM empresa: qualquer distância é permitida, mesmo para o
  //        mesmo coach ─────────────────────────────────────────────────────
  const { data: noCompanyStudent, error: noCompanyStudentErr } = await admin
    .from("students")
    .insert({ full_name: `QA Plan Aluno Sem Empresa ${stamp}`, coach_id: companyCoachId, company_id: null })
    .select("id")
    .single();
  if (noCompanyStudentErr) throw new Error(`seed noCompanyStudent: ${noCompanyStudentErr.message}`);
  cleanup.studentIds.push(noCompanyStudent.id);
  {
    const { data, error } = await coachClient
      .from("training_plans")
      .insert({ student_id: noCompanyStudent.id, coach_id: companyCoachId, plan_type: "42km", payload: {} })
      .select("id");
    record(
      "Aluno sem empresa: coach CONSEGUE criar planilha de 42km",
      !error && (data ?? []).length === 1,
      error ? `bloqueado (${error.code ?? error.message})` : "ok",
    );
  }

  // ── 21. Empresa vira Completo: 10/21/42km passam a ser permitidos para o
  //        mesmo coach/aluno que antes era bloqueado ──────────────────────────
  {
    const { error } = await adminClient.rpc("update_company_plan", { _company_id: seedCompany.id, _new_plan: "completo" });
    if (error) throw new Error(`upgrade seedCompany para completo: ${error.message}`);
  }
  let completoPlanId = null;
  for (const planType of ["10km", "21km", "42km"]) {
    const { data, error } = await coachClient
      .from("training_plans")
      .insert({ student_id: basicoStudent.id, coach_id: companyCoachId, plan_type: planType, payload: { nivel: 1 } })
      .select("id")
      .single();
    record(
      `Empresa Completo: coach CONSEGUE criar planilha de ${planType}`,
      !error && !!data?.id,
      error ? `bloqueado (${error.code ?? error.message})` : `sucesso, id=${data?.id}`,
    );
    if (planType === "21km" && data?.id) completoPlanId = data.id;
  }

  // ── 22. Downgrade de volta para Básico: a planilha de 21km criada acima
  //        (agora "existente") continua totalmente editável — UPDATE não é
  //        afetado pela policy RESTRICTIVE (só cobre INSERT) ────────────────
  {
    const { error } = await adminClient.rpc("update_company_plan", { _company_id: seedCompany.id, _new_plan: "basico" });
    if (error) throw new Error(`downgrade seedCompany para basico: ${error.message}`);
  }
  if (completoPlanId) {
    const { data, error } = await coachClient
      .from("training_plans")
      .update({ payload: { nivel: 2, editado: true } })
      .eq("id", completoPlanId)
      .select("id, payload")
      .single();
    record(
      "Pós-downgrade: UPDATE de planilha de 21km JÁ EXISTENTE continua permitido",
      !error && data?.payload?.editado === true,
      error ? error.message : "ok",
    );

    // ── 23. Reativação de planilha arquivada continua permitida (também é UPDATE) ──
    const { error: archiveErr } = await coachClient
      .from("training_plans")
      .update({ status: "arquivada" })
      .eq("id", completoPlanId);
    const { error: reactivateErr, data: reactivated } = await coachClient
      .from("training_plans")
      .update({ status: "ativa" })
      .eq("id", completoPlanId)
      .select("status")
      .single();
    record(
      "Pós-downgrade: arquivar e reativar planilha de 21km JÁ EXISTENTE continua permitido",
      !archiveErr && !reactivateErr && reactivated?.status === "ativa",
      archiveErr?.message ?? reactivateErr?.message ?? "ok",
    );

    // ── 24. Copiar/duplicar = nova linha = INSERT = bloqueado. Não existe
    //        feature de cópia no app hoje; isto simula exatamente o que uma
    //        feature futura reaproveitando este mesmo caminho produziria: uma
    //        SEGUNDA linha de 21km para o mesmo aluno. ─────────────────────
    const { data: dup, error: dupErr } = await coachClient
      .from("training_plans")
      .insert({ student_id: basicoStudent.id, coach_id: companyCoachId, plan_type: "21km", payload: { copiado_de: completoPlanId } })
      .select("id");
    record(
      "Pós-downgrade: 'copiar/duplicar' planilha de 21km (nova linha) é bloqueado",
      !!dupErr && (dup ?? []).length === 0,
      dupErr ? `bloqueado (${dupErr.code ?? dupErr.message})` : "INSERIU CÓPIA SEM ERRO — falha de segurança",
    );
  }

  // ── 25. Teste de 3km continua liberado, mesmo para o aluno da empresa
  //        Básica — tabela `tests` não é afetada por nenhuma policy nova ────
  {
    const { data, error } = await coachClient
      .from("tests")
      .insert({
        student_id: basicoStudent.id,
        coach_id: companyCoachId,
        test_type: "3km",
        test_date: new Date().toISOString().slice(0, 10),
        duration_seconds: 900,
      })
      .select("id");
    record(
      "Teste de 3km continua liberado para aluno de empresa no Plano Básico",
      !error && (data ?? []).length === 1,
      error ? `bloqueado indevidamente (${error.code ?? error.message})` : "ok",
    );
  }

  // ═══════════════════════════════════════════════════════════════════════
  // Fase 3: todo treinador tem empresa própria — backfill + criação de novo
  //         treinador + edição do nome da empresa pelo owner.
  // ═══════════════════════════════════════════════════════════════════════

  // Qualquer company_id retornado como 'created' por backfill_coach_companies()
  // é registrado para limpeza, mesmo que pertença a um usuário criado em
  // fixtures de fases anteriores (ex.: plainUserId da Fase 1 também tem
  // app_role='coach' via handle_new_user() e nenhuma empresa — é elegível de
  // verdade, o backfill deve mesmo processá-lo).
  function trackBackfillCompanies(rows) {
    for (const r of rows ?? []) {
      if (r.action === "created" && r.company_id) cleanup.companyIds.push(r.company_id);
    }
  }

  // ── 26. Dois treinadores sem empresa (fixtures novas, com nome real) ──────
  const backfillCoachAId = await createUser(`qa-plan-backfillA-${stamp}@example.invalid`, `QA Backfill Treinador A ${stamp}`);
  const backfillCoachBId = await createUser(`qa-plan-backfillB-${stamp}@example.invalid`, `QA Backfill Treinador B ${stamp}`);

  // Treinador sem nome válido: simula profiles.full_name NULL depois da
  // criação (o trigger sempre cai no email como fallback, então isto precisa
  // ser forçado diretamente) — deve ser pulado, nunca inventar nome.
  const noNameCoachId = await createUser(`qa-plan-backfill-noname-${stamp}@example.invalid`);
  await admin.from("profiles").update({ full_name: null }).eq("id", noNameCoachId);

  // Corredor sem empresa: não deve receber nenhuma.
  const runnerId = await createRunnerUser(`qa-plan-backfill-runner-${stamp}@example.invalid`, `QA Backfill Corredor ${stamp}`);

  // Treinador que TAMBÉM é administrador global (dual role: coach + admin em
  // user_roles), nome válido, sem empresa — fixture dedicada e explícita
  // para o requisito "admin global nunca pode receber empresa automática,
  // mesmo que também possua papel coach". Não depende de globalAdminId ter
  // ganhado 'coach' incidentalmente via handle_new_user(); aqui o dual role
  // é o próprio propósito declarado do fixture.
  const adminCoachId = await createUser(`qa-plan-backfill-admincoach-${stamp}@example.invalid`, `QA Backfill Admin+Coach ${stamp}`);
  await admin.from("user_roles").insert({ user_id: adminCoachId, role: "admin" });

  // ── 27. Não-admin não pode chamar backfill_coach_companies() diretamente ──
  {
    const { error } = await coachClient.rpc("backfill_coach_companies");
    record(
      "Coach comum NÃO consegue chamar backfill_coach_companies()",
      !!error,
      error ? `bloqueado (${error.message})` : "EXECUTOU BACKFILL SEM SER ADMIN — falha de segurança crítica",
    );
  }

  // ── 28. Primeira execução do backfill via sessão autenticada de admin
  //        global (a própria migration já validou a invocação sem sessão,
  //        rodando como o role postgres durante `db reset` — ver migration
  //        20260806091000; aqui testa-se o caminho de reexecução manual). ──
  const { data: run1, error: run1Err } = await adminClient.rpc("backfill_coach_companies");
  if (run1Err) throw new Error(`backfill_coach_companies (run1): ${run1Err.message}`);
  trackBackfillCompanies(run1);

  const byUser = (rows, id) => (rows ?? []).find((r) => r.user_id === id);

  record(
    "Backfill: treinador A sem empresa recebe uma empresa (action=created)",
    byUser(run1, backfillCoachAId)?.action === "created" && !!byUser(run1, backfillCoachAId)?.company_id,
    JSON.stringify(byUser(run1, backfillCoachAId)),
  );
  record(
    "Backfill: treinador B sem empresa recebe uma empresa (action=created)",
    byUser(run1, backfillCoachBId)?.action === "created" && !!byUser(run1, backfillCoachBId)?.company_id,
    JSON.stringify(byUser(run1, backfillCoachBId)),
  );
  record(
    "Backfill: treinador sem nome válido é pulado (action=skipped_no_name), nenhuma empresa inventada",
    byUser(run1, noNameCoachId)?.action === "skipped_no_name" && !byUser(run1, noNameCoachId)?.company_id,
    JSON.stringify(byUser(run1, noNameCoachId)),
  );
  record(
    "Backfill: corredor sem empresa NÃO aparece no resultado (não é coach)",
    !byUser(run1, runnerId),
    JSON.stringify(byUser(run1, runnerId)),
  );
  record(
    "Backfill: admin global (também tem app_role coach) NÃO aparece no resultado",
    !byUser(run1, globalAdminId),
    JSON.stringify(byUser(run1, globalAdminId)),
  );
  record(
    "Backfill: usuário com admin+coach, nome válido, sem empresa NÃO recebe empresa automática",
    !byUser(run1, adminCoachId),
    JSON.stringify(byUser(run1, adminCoachId)),
  );
  {
    const { count } = await admin
      .from("company_members")
      .select("id", { count: "exact", head: true })
      .eq("user_id", adminCoachId);
    record(
      "Backfill: usuário admin+coach continua com 0 vínculos em company_members após o backfill",
      count === 0,
      `count=${count}`,
    );
  }
  record(
    "Backfill: coach que já tinha empresa (companyCoachId) NÃO aparece no resultado",
    !byUser(run1, companyCoachId),
    JSON.stringify(byUser(run1, companyCoachId)),
  );

  const backfillCompanyAId = byUser(run1, backfillCoachAId)?.company_id ?? null;

  if (backfillCompanyAId) {
    const { data: companyA } = await admin
      .from("companies")
      .select("name, plan, slug")
      .eq("id", backfillCompanyAId)
      .single();
    record(
      "Backfill: empresa criada tem plan='completo' e nome = nome do treinador",
      companyA?.plan === "completo" && companyA?.name === `QA Backfill Treinador A ${stamp}`,
      JSON.stringify(companyA),
    );

    const { data: memberA } = await admin
      .from("company_members")
      .select("role, can_manage_students, can_manage_training")
      .eq("company_id", backfillCompanyAId)
      .eq("user_id", backfillCoachAId)
      .single();
    record(
      "Backfill: treinador vira owner com can_manage_students=true e can_manage_training=true",
      memberA?.role === "owner" && memberA?.can_manage_students === true && memberA?.can_manage_training === true,
      JSON.stringify(memberA),
    );

    const { data: historyA } = await admin
      .from("company_plan_history")
      .select("previous_plan, new_plan, changed_by, origin")
      .eq("company_id", backfillCompanyAId);
    const rowA = (historyA ?? [])[0];
    record(
      "Backfill: histórico inicial correto (previous_plan=NULL, new_plan=completo, origin=coach_company_backfill)",
      (historyA ?? []).length === 1 &&
        rowA?.previous_plan === null &&
        rowA?.new_plan === "completo" &&
        rowA?.origin === "coach_company_backfill",
      JSON.stringify(rowA),
    );
  }

  // ── 29. Reexecutar o backfill não duplica nada (idempotência) ────────────
  const { data: run2, error: run2Err } = await adminClient.rpc("backfill_coach_companies");
  if (run2Err) throw new Error(`backfill_coach_companies (run2): ${run2Err.message}`);
  trackBackfillCompanies(run2);

  record(
    "Backfill: reexecução NÃO reprocessa treinador A (já tem empresa)",
    !byUser(run2, backfillCoachAId),
    JSON.stringify(byUser(run2, backfillCoachAId)),
  );
  record(
    "Backfill: reexecução NÃO reprocessa treinador B (já tem empresa)",
    !byUser(run2, backfillCoachBId),
    JSON.stringify(byUser(run2, backfillCoachBId)),
  );
  if (backfillCompanyAId) {
    const { count } = await admin
      .from("company_members")
      .select("id", { count: "exact", head: true })
      .eq("user_id", backfillCoachAId);
    record(
      "Backfill: reexecução não duplica o vínculo de company_members do treinador A (continua exatamente 1)",
      count === 1,
      `count=${count}`,
    );
  }

  // ── 30. create_coach_with_company: exige plano explicitamente (sem default) ──
  {
    const futureCoachNoPlanId = await createUser(`qa-plan-newcoach-noplan-${stamp}@example.invalid`, `QA Novo Treinador SemPlano ${stamp}`);
    const { error } = await adminClient.rpc("create_coach_with_company", {
      _user_id: futureCoachNoPlanId,
      _company_name: `QA Novo Treinador SemPlano ${stamp}`,
      _billing_cycle: "annual",
    });
    record(
      "create_coach_with_company SEM _plan falha (sem default no parâmetro)",
      !!error,
      error ? `bloqueado (${error.message})` : "CRIOU EMPRESA SEM PLANO — falha de segurança",
    );
  }

  // ── 31. create_coach_with_company: coach comum não pode chamar ────────────
  {
    const futureCoachId = await createUser(`qa-plan-newcoach-illicit-${stamp}@example.invalid`, `QA Novo Treinador Ilícito ${stamp}`);
    const { error } = await coachClient.rpc("create_coach_with_company", {
      _user_id: futureCoachId,
      _company_name: `QA Novo Treinador Ilícito ${stamp}`,
      _plan: "completo",
      _billing_cycle: "annual",
    });
    record(
      "Coach comum NÃO consegue chamar create_coach_with_company",
      !!error,
      error ? `bloqueado (${error.message})` : "COACH COMUM CRIOU EMPRESA PARA OUTRO USUÁRIO — falha de segurança crítica",
    );
  }

  // ── 32. create_coach_with_company: admin global cria novo treinador com
  //        Básico e com Completo — cada um recebe exatamente o plano escolhido ──
  let newCoachBasicoCompanyId = null;
  {
    const newCoachBasicoId = await createUser(`qa-plan-newcoach-basico-${stamp}@example.invalid`, `QA Novo Treinador Básico ${stamp}`);
    const { data, error } = await adminClient
      .rpc("create_coach_with_company", {
        _user_id: newCoachBasicoId,
        _company_name: `QA Novo Treinador Básico ${stamp}`,
        _plan: "basico",
        _billing_cycle: "annual",
      })
      .single();
    record("Admin global cria novo treinador com Plano Básico → empresa recebe Básico", !error && !!data?.company_id, error?.message);
    if (data?.company_id) {
      newCoachBasicoCompanyId = data.company_id;
      cleanup.companyIds.push(data.company_id);
      const { data: company } = await admin.from("companies").select("plan").eq("id", data.company_id).single();
      record("Empresa do novo treinador Básico tem plan='basico'", company?.plan === "basico", JSON.stringify(company));
    }
  }
  {
    const newCoachCompletoId = await createUser(`qa-plan-newcoach-completo-${stamp}@example.invalid`, `QA Novo Treinador Completo ${stamp}`);
    const { data, error } = await adminClient
      .rpc("create_coach_with_company", {
        _user_id: newCoachCompletoId,
        _company_name: `QA Novo Treinador Completo ${stamp}`,
        _plan: "completo",
        _billing_cycle: "annual",
      })
      .single();
    record("Admin global cria novo treinador com Plano Completo → empresa recebe Completo", !error && !!data?.company_id, error?.message);
    if (data?.company_id) {
      cleanup.companyIds.push(data.company_id);
      const { data: company } = await admin.from("companies").select("plan").eq("id", data.company_id).single();
      record("Empresa do novo treinador Completo tem plan='completo'", company?.plan === "completo", JSON.stringify(company));
    }
  }

  // ── 33. create_coach_with_company: usuário que já tem empresa não recebe outra ──
  if (backfillCompanyAId) {
    const { error } = await adminClient.rpc("create_coach_with_company", {
      _user_id: backfillCoachAId,
      _company_name: "QA Segunda Empresa Indevida",
      _plan: "completo",
      _billing_cycle: "annual",
    });
    record(
      "create_coach_with_company recusa criar 2ª empresa para quem já tem uma",
      !!error,
      error ? `bloqueado (${error.message})` : "CRIOU SEGUNDA EMPRESA — falha de segurança",
    );
  }

  // ── 33b. Falha de create_coach_with_company + compensação: simula
  //         exatamente o que admin-coaches.functions.ts faz quando a RPC
  //         falha DEPOIS do usuário já existir no Admin Auth — remove o
  //         usuário e confirma que nenhum profile/role/empresa/histórico/
  //         membership órfão permanece. profiles e user_roles têm
  //         ON DELETE CASCADE a partir de auth.users, então a remoção do
  //         usuário já é o mecanismo real de limpeza (não uma limpeza extra
  //         do teste). ────────────────────────────────────────────────────
  {
    const compensationEmail = `qa-plan-compensation-${stamp}@example.invalid`;
    const compensationId = await createUser(compensationEmail, `QA Compensação ${stamp}`);

    // Força uma falha real e determinística na RPC (nome de empresa vazio)
    // — a mesma validação que a RPC já aplica antes de qualquer INSERT.
    const { error: failErr } = await adminClient.rpc("create_coach_with_company", {
      _user_id: compensationId,
      _company_name: "   ",
      _plan: "completo",
      _billing_cycle: "annual",
    });
    record(
      "Cenário de falha (pré-condição): create_coach_with_company falha para nome de empresa inválido",
      !!failErr,
      failErr ? failErr.message : "NÃO FALHOU — pré-condição do teste de compensação inválida",
    );

    // Compensação: exatamente a chamada que admin-coaches.functions.ts faz
    // quando companyErr existe.
    const { error: deleteErr } = await admin.auth.admin.deleteUser(compensationId);
    record(
      "Compensação: remoção do usuário após falha da RPC é bem-sucedida",
      !deleteErr,
      deleteErr ? deleteErr.message : "ok",
    );
    // Já foi removido manualmente acima — tira da lista de cleanup para o
    // teardown final não tentar deletar de novo (idempotente, mas
    // desnecessário).
    cleanup.userIds = cleanup.userIds.filter((id) => id !== compensationId);

    const { data: userAfter } = await admin.auth.admin.getUserById(compensationId).catch(() => ({ data: null }));
    record(
      "Compensação: usuário de Admin Auth realmente não existe mais",
      !userAfter?.user,
      JSON.stringify(userAfter?.user?.id ?? null),
    );

    const { data: profileAfter } = await admin.from("profiles").select("id").eq("id", compensationId).maybeSingle();
    record("Compensação: nenhum profile órfão permanece", !profileAfter, JSON.stringify(profileAfter));

    const { data: roleAfter } = await admin.from("user_roles").select("id").eq("user_id", compensationId);
    record("Compensação: nenhum user_roles órfão permanece", (roleAfter ?? []).length === 0, JSON.stringify(roleAfter));

    const { data: companyAfter } = await admin.from("companies").select("id").eq("created_by", compensationId);
    record("Compensação: nenhuma empresa órfã foi criada", (companyAfter ?? []).length === 0, JSON.stringify(companyAfter));

    const { data: memberAfter } = await admin.from("company_members").select("id").eq("user_id", compensationId);
    record(
      "Compensação: nenhum vínculo (company_members) órfão permanece",
      (memberAfter ?? []).length === 0,
      JSON.stringify(memberAfter),
    );

    const { data: historyAfter } = await admin.from("company_plan_history").select("id").eq("changed_by", compensationId);
    record(
      "Compensação: nenhum histórico de plano órfão referenciando o usuário removido",
      (historyAfter ?? []).length === 0,
      JSON.stringify(historyAfter),
    );
  }

  // ── 34. Owner altera o nome da própria empresa; slug e perfil pessoal
  //        permanecem intactos ──────────────────────────────────────────────
  if (newCoachBasicoCompanyId) {
    const newCoachBasicoEmail = `qa-plan-newcoach-basico-${stamp}@example.invalid`;
    const newCoachClient = await signIn(newCoachBasicoEmail);
    const { data: before } = await admin.from("companies").select("name, slug").eq("id", newCoachBasicoCompanyId).single();

    const { data: renamed, error: renameErr } = await newCoachClient
      .rpc("update_own_company_name", { _company_id: newCoachBasicoCompanyId, _new_name: `Nome Renomeado ${stamp}` })
      .single();
    record(
      "Owner CONSEGUE alterar o nome da própria empresa",
      !renameErr && renamed?.name === `Nome Renomeado ${stamp}`,
      renameErr ? renameErr.message : JSON.stringify(renamed),
    );
    record(
      "Renomear a empresa mantém o slug original (evita quebrar URLs)",
      renamed?.slug === before?.slug && !!renamed?.slug,
      `antes=${before?.slug} depois=${renamed?.slug}`,
    );

    const { data: ownerMember } = await admin
      .from("company_members")
      .select("user_id")
      .eq("company_id", newCoachBasicoCompanyId)
      .eq("role", "owner")
      .single();
    const { data: profileAfter } = await admin
      .from("profiles")
      .select("full_name")
      .eq("id", ownerMember.user_id)
      .single();
    record(
      "Nome pessoal (profiles.full_name) do treinador permanece independente do nome da empresa",
      profileAfter?.full_name === `QA Novo Treinador Básico ${stamp}`,
      JSON.stringify(profileAfter),
    );

    // Owner não altera plano — nem através desta RPC (não existe parâmetro
    // para isso), nem via UPDATE direto na tabela. Não há policy de UPDATE em
    // companies para não-admin, então este UPDATE é filtrado pela RLS (0
    // linhas afetadas, sem erro do Postgrest) — por isso a checagem real é
    // "o plano continua o mesmo depois", não "retornou erro".
    const { data: planBefore } = await admin.from("companies").select("plan").eq("id", newCoachBasicoCompanyId).single();
    await newCoachClient.from("companies").update({ plan: "completo" }).eq("id", newCoachBasicoCompanyId);
    const { data: planAfter } = await admin.from("companies").select("plan").eq("id", newCoachBasicoCompanyId).single();
    record(
      "Owner NÃO consegue alterar o plano da própria empresa via UPDATE direto",
      planAfter?.plan === planBefore?.plan,
      `antes=${planBefore?.plan} depois=${planAfter?.plan}`,
    );

    // ── 35. Não-owner (coach e admin DA PRÓPRIA empresa) não altera o nome —
    //        companyCoachId/companyAdminId são membros de seedCompany com
    //        role coach/admin (não owner); testa contra a própria empresa
    //        deles, não uma empresa alheia. ─────────────────────────────────
    const { error: coachRenameErr } = await coachClient
      .rpc("update_own_company_name", { _company_id: seedCompany.id, _new_name: "Nome Indevido" });
    record(
      "Coach da própria empresa (company_role coach, não owner) NÃO consegue renomear (regra é owner-only)",
      !!coachRenameErr,
      coachRenameErr ? `bloqueado (${coachRenameErr.message})` : "COACH RENOMEOU SEM SER OWNER — falha de segurança crítica",
    );

    const companyAdminClient = await signIn(`qa-plan-cadmin-${stamp}@example.invalid`);
    const { error: companyAdminRenameErr } = await companyAdminClient
      .rpc("update_own_company_name", { _company_id: seedCompany.id, _new_name: "Nome Indevido" });
    record(
      "Admin da própria empresa (company_role admin, não owner) NÃO consegue renomear (regra é owner-only)",
      !!companyAdminRenameErr,
      companyAdminRenameErr ? `bloqueado (${companyAdminRenameErr.message})` : "ADMIN DE EMPRESA RENOMEOU SEM SER OWNER — falha de segurança",
    );

    const { error: crossCompanyErr } = await coachClient
      .rpc("update_own_company_name", { _company_id: newCoachBasicoCompanyId, _new_name: "Nome Indevido" });
    record(
      "Coach de OUTRA empresa (sem nenhum vínculo) NÃO consegue renomear esta empresa",
      !!crossCompanyErr,
      crossCompanyErr ? `bloqueado (${crossCompanyErr.message})` : "RENOMEOU EMPRESA ALHEIA — falha de segurança crítica",
    );

    const runnerClient = await signIn(`qa-plan-backfill-runner-${stamp}@example.invalid`);
    const { error: runnerRenameErr } = await runnerClient
      .rpc("update_own_company_name", { _company_id: newCoachBasicoCompanyId, _new_name: "Nome Indevido" });
    record(
      "Corredor NÃO consegue alterar nome de empresa nenhuma",
      !!runnerRenameErr,
      runnerRenameErr ? `bloqueado (${runnerRenameErr.message})` : "CORREDOR ALTEROU EMPRESA — falha de segurança crítica",
    );
  }

  // ── 36. Regressão: bloqueio de planilhas por plano (Fase 2) continua
  //        funcionando após todo o trabalho da Fase 3 — reusa o aluno Básico
  //        já existente (seedCompany voltou a 'basico' no teste 22) ─────────
  {
    const { data, error } = await coachClient
      .from("training_plans")
      .insert({ student_id: basicoStudent.id, coach_id: companyCoachId, plan_type: "10km", payload: {} })
      .select("id");
    record(
      "Regressão Fase 2: empresa Básica ainda bloqueia criação de 10km após mudanças da Fase 3",
      !!error && (data ?? []).length === 0,
      error ? `bloqueado (${error.code ?? error.message})` : "INSERIU SEM ERRO — regressão na Fase 2",
    );
  }

  // ═══════════════════════════════════════════════════════════════════════
  // Fase 4: treinador criado manualmente pelo admin global nasce com e-mail
  //         confirmado (evita o caso real de produção — dois treinadores reais
  //         — em que o fluxo público de
  //         "solicitação de treinador" deixa o e-mail pendente de
  //         confirmação, e a aprovação da solicitação por si só nunca
  //         confirma o e-mail). Reproduz exatamente a chamada que
  //         admin-coaches.functions.ts/createCoachAccount faz
  //         (email_confirm: true), sem invocar o server function em si
  //         (que depende do runtime do TanStack Start).
  // ═══════════════════════════════════════════════════════════════════════

  // ── 37. Criação manual (email_confirm: true): nasce confirmado ────────────
  {
    const manualEmail = `qa-plan-manual-coach-${stamp}@example.invalid`;
    const manualName = `QA Manual Coach ${stamp}`;
    const { data: created, error: createErr } = await admin.auth.admin.createUser({
      email: manualEmail,
      password: PASSWORD,
      email_confirm: true,
      user_metadata: { full_name: manualName, created_by_admin: true },
    });
    if (createErr) throw new Error(`createUser manual coach: ${createErr.message}`);
    cleanup.userIds.push(created.user.id);

    record(
      "Criação manual pelo admin (email_confirm: true): usuário nasce com email_confirmed_at preenchido",
      !!created.user.email_confirmed_at,
      created.user.email_confirmed_at ? "ok" : "email_confirmed_at NULO — regressão do caso de produção",
    );

    // A criação de empresa/plano/vínculo owner continua funcionando para um
    // treinador criado por este caminho (não regrediu com a correção).
    const { data: companyResult, error: companyErr } = await adminClient
      .rpc("create_coach_with_company", { _user_id: created.user.id, _company_name: manualName, _plan: "completo", _billing_cycle: "annual" })
      .single();
    record(
      "Treinador criado manualmente (confirmado): create_coach_with_company continua funcionando",
      !companyErr && !!companyResult?.company_id,
      companyErr?.message,
    );
    if (companyResult?.company_id) {
      cleanup.companyIds.push(companyResult.company_id);
      const { data: member } = await admin
        .from("company_members")
        .select("role, can_manage_students, can_manage_training")
        .eq("company_id", companyResult.company_id)
        .eq("user_id", created.user.id)
        .single();
      record(
        "Vínculo owner com permissões corretas para o treinador criado manualmente",
        member?.role === "owner" && member?.can_manage_students === true && member?.can_manage_training === true,
        JSON.stringify(member),
      );
    }
  }

  // ── 38. Fluxo público (self-service) continua SEM confirmação automática ──
  // Simula o mesmo formato de metadata do fluxo real de "solicitação de
  // treinador" (signup_type: 'coach_application', sem email_confirm) — prova
  // que a correção acima é exclusiva do caminho administrativo, não afeta
  // (nem bypassa) a confirmação de quem se cadastra sozinho.
  {
    const publicEmail = `qa-plan-public-signup-${stamp}@example.invalid`;
    const { data: created, error: createErr } = await admin.auth.admin.createUser({
      email: publicEmail,
      password: PASSWORD,
      user_metadata: { signup_type: "coach_application", full_name: `QA Public Signup ${stamp}` },
    });
    if (createErr) throw new Error(`createUser public signup: ${createErr.message}`);
    cleanup.userIds.push(created.user.id);

    record(
      "Fluxo público (self-service) continua SEM email_confirm automático (email_confirmed_at nulo)",
      !created.user.email_confirmed_at,
      created.user.email_confirmed_at ? "EMAIL CONFIRMADO AUTOMATICAMENTE — regressão na confirmação pública" : "ok, ainda não confirmado",
    );
  }

  // ── 39. Nenhuma senha foi exposta em nenhum resultado registrado até aqui ──
  {
    const leaked = results.some((r) => (r.detail ?? "").includes(PASSWORD));
    record("Nenhuma senha de fixture foi exposta em nenhum resultado registrado", !leaked, leaked ? "SENHA VAZOU EM UM record()" : "ok");
  }
}

async function teardown() {
  // training_plans/tests cascade from students (ON DELETE CASCADE), so
  // deleting the student rows is enough to clean up everything Fase 2 created.
  for (const id of cleanup.studentIds ?? []) {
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
    // company_plan_history/company_members both cascade from companies, but
    // deleted explicitly first anyway, matching verify-multitenant-rls.mjs's
    // defensive teardown style. Neither guard trigger blocks DELETE.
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
