/**
 * Verifica as migrations do Garmin (base e ciclo de vida) no Supabase LOCAL.
 *
 * Aplica as migrations (se ainda não estiverem aplicadas) e roda
 * supabase/tests/garmin_{phase1,lifecycle,coach_sending,activities,run_details,webhook_log,diagnostics,run_links,integrity,run_review}.sql, company_training_criteria.sql e student_invites.sql numa única transação que sempre termina em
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

const migrations = [
  ["garmin_connections", "20261222120000_garmin_phase1_foundation.sql"],
  ["garmin_audit_events", "20261222150000_garmin_lifecycle.sql"],
  ["garmin_workout_sends", "20261223120000_garmin_coach_sending.sql"],
  ["garmin_activities", "20261223150000_garmin_activities.sql"],
  ["student_invites", "20261223180000_student_invites.sql"],
  ["garmin_run_details", "20261224180000_garmin_run_details.sql"],
  [
    "garmin_recent_runs",
    "20261224210000_garmin_recent_runs_device.sql",
    "EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'garmin_recent_runs' AND 'device_name' = ANY (proargnames))",
  ],
  ["garmin_webhook_log", "20261224230000_garmin_webhook_log.sql"],
  ["calendar_workouts", "20261224090000_training_calendar.sql"],
  ["garmin_run_links", "20261225090000_garmin_run_links.sql"],
  ["company_training_criteria", "20261225120000_company_training_criteria.sql"],
  ["garmin_send_log", "20261228120000_garmin_diagnostics.sql"],
  ["garmin_activity_issues", "20261228150000_garmin_activity_integrity.sql"],
  ["garmin_run_decisions", "20261228180000_garmin_run_review.sql"],
];
const probe = psql(
  migrations
    .map(([t, , exists]) => `SELECT ${exists ?? `to_regclass('public.${t}') IS NOT NULL`};`)
    .join("\n"),
);
if (probe.status !== 0) {
  console.error("Supabase local indisponível. Rode `npx supabase start`.\n" + probe.stderr);
  process.exit(1);
}
const applied = probe.stdout.trim().split(/\s+/);

const run = psql(
  [
    "BEGIN; SET LOCAL lock_timeout = '5s'; SET LOCAL client_min_messages = notice;",
    ...migrations.map(([, file], i) =>
      applied[i] === "t" ? "" : read(`supabase/migrations/${file}`),
    ),
    read("supabase/tests/garmin_phase1.sql").replace(/^SELECT pg_temp\.ok\(true, 'FIM'\);$/m, ""),
    read("supabase/tests/garmin_lifecycle.sql").replace(
      /^SELECT pg_temp\.ok\(true, 'FIM'\);$/m,
      "",
    ),
    read("supabase/tests/garmin_coach_sending.sql").replace(
      /^SELECT pg_temp\.ok\(true, 'FIM'\);$/m,
      "",
    ),
    read("supabase/tests/garmin_activities.sql").replace(
      /^SELECT pg_temp\.ok\(true, 'FIM'\);$/m,
      "",
    ),
    read("supabase/tests/garmin_run_details.sql").replace(
      /^SELECT pg_temp\.ok\(true, 'FIM'\);$/m,
      "",
    ),
    read("supabase/tests/garmin_webhook_log.sql"),
    read("supabase/tests/garmin_diagnostics.sql"),
    read("supabase/tests/garmin_run_links.sql"),
    read("supabase/tests/garmin_integrity.sql"),
    read("supabase/tests/garmin_run_review.sql"),
    read("supabase/tests/company_training_criteria.sql"),
    read("supabase/tests/student_invites.sql"),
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
