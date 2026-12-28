/**
 * Verifica o recebimento das corridas no Supabase LOCAL, pelo mesmo caminho do app: o
 * aviso entra pelo webhook e é gravado pela API do banco. Cobre avisos repetidos,
 * atrasados, simultâneos e fora de ordem, compostas, falha no meio e o isolamento entre
 * atletas. As regras, uma a uma, estão em supabase/tests/garmin_integrity.sql.
 *
 * Lê o endereço e as chaves de .dev.vars e recusa qualquer host não local. Só dados
 * fictícios; cria dois usuários descartáveis e apaga só eles no fim.
 *
 * Requer as migrations no banco local (npx supabase migration up --local).
 * Run: node scripts/verify-garmin-results.mjs
 */
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { createGarminActivityStore, createGarminStore } from "../src/lib/garmin-store.server.ts";
import { answerGarminWebhook } from "../src/lib/garmin-webhook.server.ts";

const vars = Object.fromEntries(
  [
    ...readFileSync(new URL("../.dev.vars", import.meta.url), "utf8").matchAll(
      /^([A-Z_]+)=["']?(.*?)["']?\r?$/gm,
    ),
  ].map((m) => [m[1], m[2]]),
);
if (!["127.0.0.1", "localhost"].includes(new URL(vars.SUPABASE_URL).hostname))
  throw new Error("Recusado: SUPABASE_URL não é local.");
const options = { auth: { persistSession: false, autoRefreshToken: false } };
const db = createClient(vars.SUPABASE_URL, vars.SUPABASE_SERVICE_ROLE_KEY, options);

let failed = 0;
function ok(pass, name) {
  if (!pass) failed++;
  console.log(`${pass ? "PASS" : "FAIL"} ${name}`);
}
async function must(query) {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data;
}

const users = [];
async function createAthlete() {
  const [email, password] = [`garmin-${randomUUID()}@example.test`, randomUUID()];
  const { data, error } = await db.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { signup_type: "runner" },
  });
  if (error) throw error;
  const id = data.user.id;
  users.push(id);
  const garminId = `garmin-${randomUUID()}`;
  await must(
    db.from("garmin_connections").insert({
      user_id: id,
      garmin_user_id: garminId,
      access_token_enc: "v1.a.b",
      refresh_token_enc: "v1.a.b",
      permissions: ["ACTIVITY_EXPORT"],
    }),
  );
  await must(
    db.from("garmin_consents").insert(
      ["activities", "activity_details"].map((purpose) => ({
        user_id: id,
        purpose,
        document_version: "teste",
      })),
    ),
  );
  return { id, garminId, email, password };
}

const real = createGarminActivityStore(db);
let breakOn = null;
const deps = {
  store: createGarminStore(db),
  activities: {
    ...real,
    receive: (user, run) =>
      run.summaryId === breakOn
        ? Promise.reject(new Error("falha simulada"))
        : real.receive(user, run),
  },
};
const send = async (kind, body) => {
  let notice;
  await answerGarminWebhook(
    kind,
    new Request("https://exemplo.test/", { method: "POST", body: JSON.stringify(body) }),
    async () => deps,
    async (n) => void (notice = n),
  );
  return { status: notice.status, handled: notice.handled, ...notice.skipped };
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const shuffled = (list) => {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

try {
  const [a, b] = [await createAthlete(), await createAthlete()];
  const day = 86_400;
  const start = Date.UTC(2027, 1, 1, 10) / 1000;
  const run = (athlete, summaryId, dayIndex, patch = {}) => ({
    userId: athlete.garminId,
    summaryId,
    activityId: 1000 + dayIndex,
    activityType: "RUNNING",
    startTimeInSeconds: start + dayIndex * day,
    startTimeOffsetInSeconds: -10800,
    durationInSeconds: 1800,
    distanceInMeters: 5000,
    maxSpeedInMetersPerSecond: 4.123456789,
    averageHeartRateInBeatsPerMinute: 150,
    activeKilocalories: 300,
    deviceName: "Relógio fictício",
    ...patch,
  });
  const rows = (athlete, ...ids) =>
    must(
      db
        .from("garmin_activities")
        .select(
          "summary_id, distance_meters, avg_heart_rate, calories, device_name, is_manual, counted, received_at",
        )
        .eq("user_id", athlete.id)
        .in("summary_id", ids)
        .order("summary_id"),
    );
  const issues = (athlete, kind) =>
    must(db.from("garmin_activity_issues").select("*").eq("user_id", athlete.id).eq("kind", kind));

  // ── Repetidos e simultâneos ──
  const first = await send("activities", { activities: [run(a, "r1", 1)] });
  ok(same(first, { status: 200, handled: 1 }), "primeira entrega grava");
  const [before] = await rows(a, "r1");
  ok(
    before.calories === 300 && before.device_name === "Relógio fictício",
    "extras na mesma gravação",
  );
  const again = await send("activities", { activities: [run(a, "r1", 1)] });
  const [after] = await rows(a, "r1");
  ok(
    same(again, { status: 200, handled: 0, duplicate: 1 }) && same(before, after),
    "entrega repetida não muda nem a data de recebimento",
  );
  const burst = await Promise.all(
    Array.from({ length: 12 }, () => send("activities", { activities: [run(a, "r2", 2)] })),
  );
  ok(
    burst.every((r) => r.status === 200) &&
      burst.reduce((n, r) => n + r.handled, 0) === 1 &&
      (await rows(a, "r2")).length === 1,
    "12 entregas simultâneas: uma grava, 11 são repetidas",
  );
  const twins = await Promise.all(
    Array.from({ length: 8 }, (_, i) =>
      send("activities", { activities: [run(a, `t${i}`, 3, { activityId: 55 })] }),
    ),
  );
  ok(
    twins.reduce((n, r) => n + r.handled, 0) === 1 &&
      (await rows(a, ...twins.map((_, i) => `t${i}`))).length === 1,
    "a mesma atividade com 8 resumos diferentes, ao mesmo tempo: uma corrida",
  );

  // ── Atrasados e fora de ordem ──
  const edited = { distanceInMeters: 5200, manual: true, deviceName: undefined };
  const final = [];
  for (let i = 0; i < 10; i++) {
    const id = `o${i}`;
    const deliveries = shuffled([
      run(a, id, 10 + i),
      run(a, id, 10 + i),
      run(a, id, 10 + i, edited),
      run(a, id, 10 + i, edited),
    ]);
    // Metade em fila, metade ao mesmo tempo.
    if (i % 2) await Promise.all(deliveries.map((d) => send("activities", [d])));
    else for (const d of deliveries) await send("activities", [d]);
    const [{ summary_id: _, received_at: __, ...row }] = await rows(a, id);
    final.push(row);
  }
  ok(
    final.every((r) => same(r, final[0])) &&
      Number(final[0].distance_meters) === 5200 &&
      final[0].is_manual &&
      final[0].device_name === "Relógio fictício",
    "10 sorteios de ordem, em fila e simultâneos: sempre o mesmo resultado",
  );
  const doubt = await send("activities", [run(a, "r1", 1, { distanceInMeters: 7000 })]);
  ok(
    doubt.conflict === 1 &&
      Number((await rows(a, "r1"))[0].distance_meters) === 5000 &&
      (await issues(a, "conflict")).length === 1,
    "versões sem como ordenar: fica a gravada e a outra é registrada",
  );

  // ── Compostas ──
  const composite = (id, dayIndex) => [
    run(a, id, dayIndex, { isParent: true }),
    ...[0, 1].map((n) =>
      run(a, `${id}-${n}`, dayIndex, {
        parentSummaryId: id,
        startTimeInSeconds: start + dayIndex * day + n * 900,
        durationInSeconds: 900,
        distanceInMeters: 2500,
      }),
    ),
  ];
  const results = [];
  for (let i = 0; i < 6; i++) {
    const id = `c${i}`;
    const parts = shuffled(composite(id, 30 + i));
    if (i % 2) await Promise.all(parts.map((p) => send("activities", [p])));
    else await send("activities", { activities: parts });
    const saved = await rows(a, id, `${id}-0`, `${id}-1`);
    results.push(saved.map((r) => r.counted).join());
  }
  ok(
    results.every((r) => r === "false,true,true"),
    "compostas em qualquer ordem: contam só as partes",
  );
  ok((await issues(a, "overlap")).length === 0, "compostas não são registradas como sobreposição");

  // ── Falha no meio ──
  breakOn = "f2";
  const three = { activities: ["f1", "f2", "f3"].map((id, i) => run(a, id, 40 + i)) };
  const partial = await send("activities", three);
  ok(
    same(partial, { status: 503, handled: 2, error: 1 }) &&
      (await rows(a, "f1", "f2", "f3")).length === 2,
    "falha em uma corrida: as outras entram e a Garmin é avisada para repetir",
  );
  breakOn = null;
  const retry = await send("activities", three);
  ok(
    same(retry, { status: 200, handled: 1, duplicate: 2 }) &&
      (await rows(a, "f1", "f2", "f3")).length === 3,
    "a repetição completa só o que faltou",
  );

  // ── Detalhes ao mesmo tempo que a corrida ──
  const detail = (athlete, dayIndex, seconds) => ({
    userId: athlete.garminId,
    summaryId: `d${dayIndex}-detail`,
    activityId: 1000 + dayIndex,
    summary: run(athlete, `d${dayIndex}`, dayIndex),
    samples: Array.from({ length: seconds }, (_, i) => ({
      startTimeInSeconds: start + dayIndex * day + i,
      heartRate: 140,
      speedMetersPerSecond: 3,
      totalDistanceInMeters: i * 3,
      timerDurationInSeconds: i,
    })),
    laps: [],
  });
  const mixed = await Promise.all([
    ...Array.from({ length: 5 }, () => send("activities", [run(a, "d50", 50)])),
    ...Array.from({ length: 5 }, () => send("activity-details", [detail(a, 50, 600)])),
  ]);
  ok(
    mixed.every((r) => r.status === 200) && mixed.reduce((n, r) => n + r.handled, 0) === 2,
    "corrida e detalhes simultâneos, sem travar nem duplicar",
  );
  ok(
    (await send("activity-details", [detail(a, 50, 300)])).stale === 1,
    "detalhe incompleto atrasado não substitui o completo",
  );

  // ── Decisões e avisos ao mesmo tempo ──
  const effective = async (id) =>
    (
      await must(
        db
          .from("garmin_runs")
          .select("distance_meters, counted")
          .eq("user_id", a.id)
          .eq("summary_id", id),
      )
    )[0];
  const decide = (kind, decision, runId, otherId = null, versionId = null) =>
    must(
      db.rpc("garmin_decide_run", {
        _user: a.id,
        _by: a.id,
        _kind: kind,
        _decision: decision,
        _run: runId,
        _other: otherId,
        _issue: versionId,
      }),
    );
  // Duas edições à mão, nas duas ordens e ao mesmo tempo.
  const edits = [5400, 5200].map((distanceInMeters) => ({ distanceInMeters, manual: true }));
  const provisional = [];
  for (const [i, order] of [edits, [...edits].reverse(), null].entries()) {
    const deliveries = (order ?? edits).map((e) => run(a, `m${i}`, 70 + i, e));
    if (order) for (const d of deliveries) await send("activities", [d]);
    else await Promise.all(deliveries.map((d) => send("activities", [d])));
    provisional.push(Number((await effective(`m${i}`)).distance_meters));
  }
  ok(
    provisional.every((m) => m === 5200) &&
      (await issues(a, "conflict")).filter((i) => i.summary_id.startsWith("m")).length === 3,
    "duas edições à mão, em qualquer ordem: o mesmo valor provisório e uma pergunta",
  );
  await send("activities", [
    run(a, "x1", 80, { activityId: 9001 }),
    run(a, "x2", 80, { activityId: 9002, distanceInMeters: 5050 }),
  ]);
  const [one, two] = await Promise.all([
    decide("overlap", "keep_one", "x1", "x2"),
    decide("overlap", "keep_one", "x2", "x1"),
    ...Array.from({ length: 6 }, (_, i) =>
      send("activities", [
        run(a, i % 2 ? "x1" : "x2", 80, {
          activityId: i % 2 ? 9001 : 9002,
          distanceInMeters: 5100 + i,
          manual: true,
        }),
      ]),
    ),
  ]);
  const [x1, x2] = [await effective("x1"), await effective("x2")];
  ok(
    [one.result, two.result].sort().join() === "already,ok" && x1.counted !== x2.counted,
    "duas pessoas decidindo juntas, com avisos chegando: vale uma decisão só",
  );
  const winner = one.result === "ok" ? one : two;
  const undone = await Promise.all(
    [1, 2].map(() =>
      must(db.rpc("garmin_undo_decision", { _user: a.id, _by: a.id, _id: winner.id })),
    ),
  );
  ok(
    undone
      .map((u) => u.result)
      .sort()
      .join() === "already,ok" &&
      (await effective("x1")).counted &&
      (await effective("x2")).counted,
    "desfazer duas vezes ao mesmo tempo desfaz uma",
  );

  // ── Isolamento ──
  await send("activities", [run(b, "r1", 1, { distanceInMeters: 9000 })]);
  ok(
    Number((await rows(b, "r1"))[0].distance_meters) === 9000 &&
      Number((await rows(a, "r1"))[0].distance_meters) === 5000,
    "o mesmo identificador em dois atletas não se mistura",
  );
  const browser = createClient(vars.SUPABASE_URL, vars.SUPABASE_PUBLISHABLE_KEY, options);
  const login = await browser.auth.signInWithPassword({ email: b.email, password: b.password });
  if (login.error) throw login.error;
  const attempts = await Promise.all([
    ...[
      "garmin_activities",
      "garmin_activity_issues",
      "garmin_run_details",
      "garmin_run_links",
    ].map((table) => browser.from(table).select("*")),
    ...["garmin_runs", "garmin_run_choices", "garmin_run_decisions"].map((table) =>
      browser.from(table).select("*"),
    ),
    browser.rpc("garmin_review", {
      _viewer: a.id,
      _student: null,
      _since: "2027-01-01",
      _unlinked_since: "2027-01-01",
    }),
    ...["garmin_send_log", "garmin_webhook_log"].map((table) => browser.from(table).select("*")),
    browser.rpc("garmin_receive_activity", { _user: a.id, _run: {} }),
    browser.rpc("garmin_recent_runs", { _viewer: a.id, _since: "2027-01-01" }),
  ]);
  ok(
    attempts.every((r) => r.error && !r.data),
    "outro atleta, com login, não lê nem grava nada da Garmin direto no banco",
  );
  await must(
    db
      .from("garmin_consents")
      .update({ revoked_at: new Date().toISOString() })
      .eq("user_id", a.id)
      .eq("purpose", "activities")
      .select("id"),
  );
  const refused = await send("activities", [run(a, "r9", 60)]);
  const left = await must(db.from("garmin_activities").select("summary_id").eq("user_id", a.id));
  const leftIssues = await must(db.from("garmin_activity_issues").select("id").eq("user_id", a.id));
  ok(
    refused.not_allowed === 1 && left.length === 0 && leftIssues.length === 0,
    "retirar a autorização apaga corridas e inconsistências e bloqueia novas",
  );
  ok((await rows(b, "r1")).length === 1, "o outro atleta continua com as dele");
} finally {
  for (const id of users) {
    const { error } = await db.auth.admin.deleteUser(id);
    if (error) {
      failed++;
      console.error(`Usuário de teste não removido: ${id}`);
    }
  }
}
console.log(failed ? `\n${failed} falharam.` : "\nTudo passou.");
process.exit(failed ? 1 : 0);
