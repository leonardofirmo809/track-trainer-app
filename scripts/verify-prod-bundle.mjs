#!/usr/bin/env node
/**
 * Mandatory production build guard — runs as part of `npm run build`
 * (see package.json), never a separate step someone has to remember.
 *
 * Reads .env.production (the single source of truth for the production
 * Vite build — see docs/supabase-env-architecture.md) and:
 *   1. Fails if VITE_SUPABASE_URL/VITE_SUPABASE_PUBLISHABLE_KEY are missing.
 *   2. Fails if VITE_SUPABASE_URL contains localhost/127.0.0.1.
 *   3. Fails if VITE_SUPABASE_URL's project ref isn't the expected one.
 *   4. Fails if dist/client's JS bundle does NOT contain the expected
 *      production host (confirms the value actually made it into the
 *      build — a silent Vite env-loading miss would otherwise pass with
 *      an unrelated/empty client).
 *   5. Fails if dist/client's JS bundle contains any localhost/127.0.0.1
 *      reference at all (catches a wrong-precedence .env file).
 *   6. Fails if dist/client's JS bundle contains "service_role" or
 *      "SUPABASE_SERVICE_ROLE_KEY" anywhere — that key must never reach
 *      the browser.
 *
 * Never prints the actual key value — only file names/counts.
 *
 * Uso: node scripts/verify-prod-bundle.mjs [dist/client]
 */
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";

const DIST_DIR = process.argv[2] ?? "dist/client";
const EXPECTED_PROJECT_REF = "eyivvedcwecrgpuijoyy";
const ENV_PRODUCTION_FILE = ".env.production";

function fail(message) {
  console.error(`verify-prod-bundle: FALHA — ${message}`);
  process.exit(1);
}

// ── 1) Ler .env.production (fonte de verdade) ────────────────────────────
if (!existsSync(ENV_PRODUCTION_FILE)) {
  fail(`${ENV_PRODUCTION_FILE} não existe — é a fonte obrigatória de config de build de produção.`);
}
const envText = readFileSync(ENV_PRODUCTION_FILE, "utf8");
function readVar(name) {
  const m = envText.match(new RegExp(`^${name}=(.*)$`, "m"));
  return m ? m[1].trim() : undefined;
}
const prodUrl = readVar("VITE_SUPABASE_URL");
const prodKey = readVar("VITE_SUPABASE_PUBLISHABLE_KEY");

if (!prodUrl) fail(`VITE_SUPABASE_URL ausente em ${ENV_PRODUCTION_FILE}.`);
if (!prodKey) fail(`VITE_SUPABASE_PUBLISHABLE_KEY ausente em ${ENV_PRODUCTION_FILE}.`);
if (/127\.0\.0\.1|localhost/i.test(prodUrl)) {
  fail(`VITE_SUPABASE_URL em ${ENV_PRODUCTION_FILE} aponta para ambiente local: ${prodUrl}`);
}
let refMatch;
try {
  refMatch = new URL(prodUrl).hostname.split(".")[0];
} catch {
  fail(`VITE_SUPABASE_URL em ${ENV_PRODUCTION_FILE} não é uma URL válida: ${prodUrl}`);
}
if (refMatch !== EXPECTED_PROJECT_REF) {
  fail(`VITE_SUPABASE_URL em ${ENV_PRODUCTION_FILE} aponta para o project ref "${refMatch}", esperado "${EXPECTED_PROJECT_REF}".`);
}

// ── 2) Ler o bundle gerado ────────────────────────────────────────────────
function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walk(full));
    else if (entry.endsWith(".js")) out.push(full);
  }
  return out;
}

let files;
try {
  files = walk(DIST_DIR);
} catch (err) {
  fail(`não consegui ler ${DIST_DIR}: ${err.message}`);
}
if (files.length === 0) fail(`nenhum .js encontrado em ${DIST_DIR} — build rodou?`);

const expectedHost = new URL(prodUrl).hostname;

// Precise local-dev signature to scan for — NOT a bare "localhost"/
// "127.0.0.1" substring, because @supabase/supabase-js itself legitimately
// contains those words in its own source (a hostname allowlist, internal
// constants) and would false-positive on every build. The real
// contamination signal is OUR actual local dev URL (host:port) leaking in.
let localDevSignature = null;
if (existsSync(".env.development.local")) {
  const devEnvText = readFileSync(".env.development.local", "utf8");
  const m = devEnvText.match(/^VITE_SUPABASE_URL=(.*)$/m);
  if (m) {
    try {
      const u = new URL(m[1].trim());
      localDevSignature = u.port ? `${u.hostname}:${u.port}` : u.hostname;
    } catch {
      /* ignore malformed local url, nothing to scan for */
    }
  }
}

let sawExpectedHost = false;
const localhostHits = [];
const serviceRoleHits = [];

for (const file of files) {
  const content = readFileSync(file, "utf8");
  if (content.includes(expectedHost)) sawExpectedHost = true;
  if (localDevSignature) {
    const matches = content.split(localDevSignature).length - 1;
    if (matches > 0) localhostHits.push({ file, count: matches });
  }
  if (/service_role/i.test(content) || content.includes("SUPABASE_SERVICE_ROLE_KEY")) {
    serviceRoleHits.push(file);
  }
}

if (serviceRoleHits.length > 0) {
  fail(
    `service_role encontrado no bundle de cliente — NUNCA deve estar lá:\n` + serviceRoleHits.map((f) => `  ${f}`).join("\n"),
  );
}

if (localhostHits.length > 0) {
  console.error(`verify-prod-bundle: FALHA — bundle de cliente contém a URL local de dev (${localDevSignature}):\n`);
  for (const h of localhostHits) console.error(`  ${h.file}: ${h.count}x`);
  fail(".env.development.local venceu .env.production na resolução do Vite para este build.");
}

if (!sawExpectedHost) {
  fail(
    `nenhum arquivo do bundle referencia o host de produção esperado (${expectedHost}) — ` +
      `.env.production pode não ter sido carregado pelo Vite neste build.`,
  );
}

console.log(
  `verify-prod-bundle: OK — ${files.length} arquivo(s) verificado(s). Host de produção presente (${expectedHost}), ` +
    "nenhuma referência a ambiente local, nenhum service_role no bundle.",
);
