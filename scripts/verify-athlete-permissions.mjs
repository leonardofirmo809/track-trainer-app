/**
 * Verifica as permissões do atleta no Supabase LOCAL.
 *
 * Roda a migration e supabase/tests/athlete_permissions.sql numa única
 * transação que sempre termina em ROLLBACK. Fala só com o container Docker
 * local — não lê URL, chave ou .env, então não alcança a produção.
 *
 * Run: node scripts/verify-athlete-permissions.mjs [--sem-migration]
 *   --sem-migration mostra o comportamento do banco como está.
 */
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const projectId = /^project_id\s*=\s*"([\w-]+)"/m.exec(read("supabase/config.toml"))[1];
const skip = process.argv.includes("--sem-migration");

// A migration é idempotente (DROP IF EXISTS + CREATE): pode ser reaplicada.
const input = [
  "BEGIN; SET LOCAL lock_timeout = '5s'; SET LOCAL client_min_messages = notice;",
  skip ? "" : read("supabase/migrations/20261222090000_restrict_athlete_self_write.sql"),
  read("supabase/tests/athlete_permissions.sql"),
  "ROLLBACK;",
].join("\n");
const args = `exec -i supabase_db_${projectId} psql -U postgres -qAtX -v ON_ERROR_STOP=1`;
const run = spawnSync("docker", args.split(" "), { input, encoding: "utf8", timeout: 60_000 });
if (run.error) throw run.error;

const lines = [...run.stderr.matchAll(/NOTICE:\s+((?:PASS|FAIL) .*)/g)].map((m) => m[1].trim());
for (const line of lines) console.log(line);
const failed = lines.filter((l) => l.startsWith("FAIL")).length;
const finished = lines.at(-1) === "PASS FIM";
if (run.status !== 0 || !finished)
  console.error("\nInterrompido:\n" + run.stderr.replace(/^.*NOTICE:.*\n/gm, ""));
console.log(`\n${lines.length - failed - (finished ? 1 : 0)} passaram, ${failed} falharam.`);
process.exit(run.status === 0 && finished && failed === 0 ? 0 : 1);
