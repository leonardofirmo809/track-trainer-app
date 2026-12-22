/**
 * Verifica a migration da Fase 1 do Garmin no Supabase LOCAL.
 *
 * Aplica a migration (se ainda não estiver aplicada) e roda
 * supabase/tests/garmin_phase1.sql numa única transação que sempre termina em
 * ROLLBACK: não deixa tabelas nem dados. Fala só com o container Docker local
 * — não lê URL, chave ou .env, então não tem como alcançar a produção.
 *
 * Run: node scripts/verify-garmin-phase1.mjs
 */
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const projectId = /^project_id\s*=\s*"([\w-]+)"/m.exec(read("supabase/config.toml"))[1];

function psql(input) {
  const run = spawnSync(
    "docker",
    [
      "exec",
      "-i",
      `supabase_db_${projectId}`,
      "psql",
      "-U",
      "postgres",
      "-qAtX",
      "-v",
      "ON_ERROR_STOP=1",
    ],
    { input, encoding: "utf8", timeout: 60_000 },
  );
  if (run.error) throw run.error;
  return run;
}

const probe = psql("SELECT to_regclass('public.garmin_connections') IS NOT NULL;");
if (probe.status !== 0) {
  console.error("Supabase local indisponível. Rode `npx supabase start`.\n" + probe.stderr);
  process.exit(1);
}
const applied = probe.stdout.trim() === "t";

const run = psql(
  [
    "BEGIN; SET LOCAL lock_timeout = '5s'; SET LOCAL client_min_messages = notice;",
    applied ? "" : read("supabase/migrations/20261221120000_garmin_phase1_foundation.sql"),
    read("supabase/tests/garmin_phase1.sql"),
    "ROLLBACK;",
  ].join("\n"),
);

const lines = [...run.stderr.matchAll(/NOTICE:\s+((?:PASS|FAIL) .*)/g)].map((m) => m[1].trim());
for (const line of lines) console.log(line);
const failed = lines.filter((l) => l.startsWith("FAIL")).length;
const finished = lines.at(-1) === "PASS FIM";
if (run.status !== 0 || !finished)
  console.error("\nInterrompido:\n" + run.stderr.replace(/^.*NOTICE:.*\n/gm, ""));
console.log(`\n${lines.length - failed - (finished ? 1 : 0)} passaram, ${failed} falharam.`);
process.exit(run.status === 0 && finished && failed === 0 ? 0 : 1);
