/**
 * Verifica a migration do calendário no Supabase LOCAL, numa transação que sempre
 * termina em ROLLBACK. Fala só com o container Docker: não lê URL nem chaves.
 *
 * Run: node scripts/verify-training-calendar.mjs
 */
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const projectId = /^project_id\s*=\s*"([\w-]+)"/m.exec(read("supabase/config.toml"))[1];
const psql = (input) =>
  spawnSync(
    "docker",
    `exec -i supabase_db_${projectId} psql -U postgres -qAtX -v ON_ERROR_STOP=1`.split(" "),
    { input, encoding: "utf8", timeout: 60_000 },
  );
const probe = psql("SELECT to_regclass('public.calendar_workouts') IS NOT NULL;");
if (probe.status !== 0) {
  console.error("Supabase local indisponível.\n" + (probe.stderr ?? probe.error));
  process.exit(1);
}
const run = psql(
  [
    "BEGIN; SET LOCAL lock_timeout = '5s'; SET LOCAL client_min_messages = notice;",
    probe.stdout.trim() === "t"
      ? ""
      : read("supabase/migrations/20261224090000_training_calendar.sql"),
    read("supabase/tests/training_calendar.sql"),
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
