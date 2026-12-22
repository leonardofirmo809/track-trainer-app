/**
 * Backup lógico cifrado do 8020Pace, com prova de restauração.
 *
 *   node scripts/backup/backup-db.mjs copiar              produção (só leitura)
 *   node scripts/backup/backup-db.mjs copiar --local      ensaio com o Supabase local
 *   node scripts/backup/backup-db.mjs verificar <arquivo> confere um backup existente
 *   node scripts/backup/backup-db.mjs restaurar <arquivo> EMERGÊNCIA: num projeto NOVO e vazio
 *
 * Rode fora do Claude Code: pede a senha. A tela mostra só contagens e nomes de
 * tabelas. Os dados passam apenas pela memória; no disco, só o arquivo cifrado.
 * A restauração usa um Postgres descartável, sem rede e em memória.
 * Passo a passo de emergência: docs/backup-e-recuperacao.md
 */
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const [mode, ...rest] = process.argv.slice(2);
const local = rest.includes("--local");
const read = (p) => readFileSync(join(root, p), "utf8");
const projectId = /^project_id\s*=\s*"([\w-]+)"/m.exec(read("supabase/config.toml"))[1];
const FINGERPRINT = read("scripts/backup/fingerprint.sql");
const FALLBACK_IMAGE = "public.ecr.aws/supabase/postgres:17.6.1.127";
const sha256 = (b) => createHash("sha256").update(b).digest("hex");

class Falha extends Error {}

/** Nunca repassa a saída do programa: ela poderia conter dados. */
function run(cmd, args, { input, label, showError = false, env } = {}) {
  return new Promise((done, fail) => {
    const p = spawn(cmd, args, { cwd: root, windowsHide: true, env: { ...process.env, ...env } });
    const out = [];
    const err = [];
    p.stdout.on("data", (d) => out.push(d));
    p.stderr.on("data", (d) => err.push(d));
    p.stdin.on("error", () => {});
    p.on("error", () => fail(new Falha(`${label}: programa não encontrado (${basename(cmd)}).`)));
    p.on("close", (code) => {
      if (code === 0) return done(Buffer.concat(out));
      const detail = showError
        ? "\n" + Buffer.concat(err).toString().split("\n").filter((l) => /ERROR|error/.test(l)).slice(0, 3).join("\n").slice(0, 400)
        : "";
      fail(new Falha(`${label}: falhou (código ${code}).${detail}`));
    });
    p.stdin.end(input);
  });
}

const cli = join(root, "node_modules/supabase/dist/supabase.js");
const target = local ? "--local" : "--linked";
const supabase = (args, label) => run(process.execPath, [cli, ...args, target], { label, showError: true });

/** Usa uma pasta própria e temporária do gpg (não guarda senha nem dados). */
async function gpg(args, passphrase, data, label) {
  const gitBin = "C:/Program Files/Git/usr/bin/";
  const bin = existsSync(gitBin + "gpg.exe") ? gitBin : "";
  const home = mkdtempSync(join(tmpdir(), "gpg-"));
  const homeArg = bin ? home.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_, d) => "/" + d.toLowerCase()) : home;
  try {
    return await run(
      bin + "gpg",
      ["--homedir", homeArg, "--no-options", "--batch", "--quiet", "--no-symkey-cache", "--pinentry-mode", "loopback", "--passphrase-fd", "0", ...args],
      { input: Buffer.concat([Buffer.from(passphrase + "\n"), data]), label },
    );
  } finally {
    await run(bin + "gpgconf", ["--homedir", homeArg, "--kill", "all"], { label: "encerrar gpg" }).catch(() => {});
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
const encrypt = (data, pass) =>
  gpg(["--symmetric", "--cipher-algo", "AES256", "--s2k-digest-algo", "SHA512", "--s2k-count", "65011712", "--compress-algo", "none"], pass, data, "cifrar");
const decrypt = (data, pass) => gpg(["--decrypt"], pass, data, "decifrar (senha errada ou arquivo alterado?)");

/**
 * Leitura de senhas. O terminal entra em modo cru UMA vez e só sai depois da última
 * pergunta: no Windows, alternar o modo entre perguntas injeta um Enter e move o cursor,
 * o que podia apagar uma pergunta ou responder a seguinte.
 */
let terminal = null;
function openTerminal() {
  if (terminal) return terminal;
  if (!process.stdin.isTTY) throw new Falha("Rode num terminal comum: a senha é digitada por você.");
  const t = { onChar: null, lastInput: 0, escape: 0 };
  t.onData = (chunk) => {
    t.lastInput = Date.now();
    for (const c of chunk) {
      // Descarta setas e as marcas de "texto colado" (ESC [ ... letra).
      if (c === "\u001b") t.escape = 1;
      else if (t.escape === 1) t.escape = c === "[" || c === "O" ? 2 : 0;
      else if (t.escape === 2) t.escape = /[@-~]/.test(c) ? 0 : 2;
      else t.onChar?.(c);
    }
  };
  process.stdin.setEncoding("utf8").on("data", t.onData).setRawMode(true).resume();
  return (terminal = t);
}
function closeTerminal() {
  if (!terminal) return;
  process.stdin.off("data", terminal.onData).pause().setRawMode(false);
  terminal = null;
}
async function askHidden(label) {
  const t = openTerminal();
  // Joga fora sobras da resposta anterior (ex.: o segundo caractere de um Enter colado).
  const start = Date.now();
  do await new Promise((r) => setTimeout(r, 50));
  while (Date.now() - Math.max(t.lastInput, start) < 200 && Date.now() - start < 2000);
  for (;;) {
    process.stdout.write(label);
    const value = await new Promise((done, fail) => {
      const typed = [];
      t.onChar = (c) => {
        if (c === "\u0003") fail(new Falha("Cancelado."));
        else if (c === "\r" || c === "\n") done(typed.join(""));
        else if (c === "\u007f" || c === "\b") return void typed.pop();
        else if (c >= " ") return void typed.push(c);
        else return;
        t.onChar = null;
      };
    }).finally(() => process.stdout.write("\n"));
    if (value) return value;
    console.log("   Nada foi recebido. Digite, ou cole com o botão direito do mouse, e aperte Enter.");
  }
}
/** As variáveis BACKUP_ENSAIO_* só valem no ensaio local, com dados fictícios. */
const ask = async (label, name) => (local && process.env[`BACKUP_ENSAIO_${name}`]) ?? askHidden(label);
async function askPassphrase(isNew) {
  if (!isNew || (local && process.env.BACKUP_ENSAIO_SENHA)) return ask("Senha de criptografia do backup: ", "SENHA");
  console.log("\nNada aparece enquanto você digita. Use 16 caracteres ou mais, sem acentos.");
  for (let attempt = 1; attempt <= 3; attempt++) {
    const pass = await askHidden("1. Crie sua senha de criptografia: ");
    if (pass.length < 16) console.log("   Senha curta demais: use pelo menos 16 caracteres.\n");
    else if (!/^[\x20-\x7e]+$/.test(pass)) console.log("   Use só letras sem acento, números e símbolos comuns.\n");
    else if ((await askHidden("2. Confirme sua senha: ")) === pass) {
      console.log("   Senhas iguais.\n");
      return pass;
    } else console.log("   As senhas não são iguais. Vamos de novo.\n");
  }
  throw new Falha("Três tentativas sem sucesso. Nada foi copiado.");
}

// ── tar mínimo (formato ustar), para o backup abrir com ferramentas comuns ──
function tar(files) {
  const blocks = [];
  for (const [name, data] of Object.entries(files)) {
    const h = Buffer.alloc(512);
    if (Buffer.byteLength(name) > 100) throw new Falha("Nome de arquivo interno longo demais.");
    h.write(name, 0);
    h.write("0000600\0", 100);
    h.write("0000000\0", 108);
    h.write("0000000\0", 116);
    h.write(data.length.toString(8).padStart(11, "0") + "\0", 124);
    h.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, "0") + "\0", 136);
    h.write("        ", 148);
    h.write("0", 156);
    h.write("ustar\0" + "00", 257);
    h.write([...h].reduce((a, b) => a + b, 0).toString(8).padStart(6, "0") + "\0 ", 148);
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}
function untar(buf) {
  const files = {};
  for (let i = 0; i + 512 <= buf.length && buf[i] !== 0; ) {
    const field = (from, to) => buf.toString("utf8", i + from, i + to).replace(/\0.*$/s, "");
    const size = parseInt(field(124, 136), 8);
    files[field(0, 100)] = buf.subarray(i + 512, i + 512 + size);
    i += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

// ── origem ──────────────────────────────────────────────────────────────────
async function query(sqlArgs, label) {
  const out = (await supabase(["db", "query", ...sqlArgs, "-o", "json"], label)).toString();
  const parsed = JSON.parse(out.slice(out.search(/[[{]/)));
  return Array.isArray(parsed) ? parsed : parsed.rows;
}
const asObject = (v) => (typeof v === "string" ? JSON.parse(v) : v);
const fingerprintSource = async () => asObject((await query(["-f", "scripts/backup/fingerprint.sql"], "conferir a origem"))[0].fp);

/**
 * O Supabase concede acesso automático a todo objeto novo em public. Sem tirar isso
 * antes, a cópia ficaria com MAIS permissões que o original. O arquivo 3 repõe os
 * padrões verdadeiros no fim.
 */
const PREPARE = ["TABLES", "SEQUENCES", "FUNCTIONS"]
  .map((k) => `ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON ${k} FROM postgres, anon, authenticated, service_role;`)
  .join("\n") + "\n";

/** Gatilhos que chamam public.* e políticas: criados à parte, depois do schema public. */
function splitManaged(sql) {
  const extras = [];
  const take = (re) => (sql = sql.replace(re, (s) => (extras.push(s), "")));
  take(/^CREATE (?:OR REPLACE )?TRIGGER (?:(?!;$)[\s\S])*?EXECUTE FUNCTION "public"\.[^;]*;$/gm);
  take(/^CREATE POLICY [\s\S]*?;$/gm);
  return { managed: sql, extras: extras.join("\n\n") + "\n" };
}

/** Tabelas internas que o Supabase não deixa restaurar. Hoje vazias: se encherem, para e avisa. */
const INTERNAL = ["storage.buckets_vectors", "storage.vector_indexes"];

async function fetchFiles() {
  const [{ n }] = await query([`select ${INTERNAL.map((t) => `(select count(*) from ${t})`).join(" + ")} as n`], "conferir tabelas internas");
  if (Number(n) > 0) throw new Falha("As tabelas de busca vetorial do Storage têm dados, que este backup não cobre.");
  const rows = await query(
    ["select o.bucket_id b, o.name n, coalesce((o.metadata->>'size')::bigint, -1) s, b.public p from storage.objects o join storage.buckets b on b.id = o.bucket_id"],
    "listar arquivos do Storage",
  );
  if (rows.some((r) => !r.p)) throw new Falha("Há arquivos em bucket privado: este backup só cobre os públicos.");
  const base = local ? "http://127.0.0.1:54321" : `https://${projectId}.supabase.co`;
  const files = {};
  const index = [];
  for (const [i, r] of rows.entries()) {
    const path = [r.b, ...r.n.split("/")].map(encodeURIComponent).join("/");
    const res = await fetch(`${base}/storage/v1/object/public/${path}`, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Falha(`Arquivo ${i + 1} do Storage respondeu ${res.status}.`);
    const data = Buffer.from(await res.arrayBuffer());
    if (Number(r.s) >= 0 && data.length !== Number(r.s)) throw new Falha(`Arquivo ${i + 1} do Storage veio incompleto.`);
    const name = `storage/${String(i).padStart(5, "0")}`;
    files[name] = data;
    index.push({ arquivo: name, bucket: r.b, nome: r.n, tipo: res.headers.get("content-type"), sha256: sha256(data) });
  }
  files["storage/indice.json"] = Buffer.from(JSON.stringify(index, null, 1));
  return { files, count: index.length };
}

// ── restauração isolada ─────────────────────────────────────────────────────
const postgresImage = () =>
  run("docker", ["inspect", "-f", "{{.Config.Image}}", `supabase_db_${projectId}`], { label: "docker" }).then(
    (b) => b.toString().trim(),
    () => FALLBACK_IMAGE,
  );

/** Os mesmos passos no ensaio e na emergência, com o usuário postgres. */
async function restoreInto(psql, files) {
  const f = (n) => files[n].toString("utf8");
  for (const [n, label] of [
    ["0-preparar.sql", "preparar permissões"],
    ["1-roles.sql", "restaurar papéis"],
    ["3-public.sql", "restaurar estrutura do sistema"],
    ["4-gatilhos-e-politicas.sql", "restaurar gatilhos e políticas de auth/storage"],
    ["5-historico-migrations.sql", "restaurar histórico de migrations"],
  ])
    await psql(f(n), label);
  await psql("BEGIN;\n" + f("6-dados.sql").replace(/^RESET ALL;$/m, "") + "\nCOMMIT;", "restaurar dados");
}

async function restoreTest(files) {
  const name = `restauracao-8020pace-${randomBytes(4).toString("hex")}`;
  const image = await postgresImage();
  const psql = (sql, label, user = "supabase_admin") =>
    // VERBOSITY=sqlstate: em caso de erro mostra só o código e a linha, nunca o conteúdo.
    run("docker", ["exec", "-i", "-e", "PGTZ=UTC", name, "psql", "-U", user, "-d", "postgres", "-h", "/var/run/postgresql", "-qAtX", "-v", "ON_ERROR_STOP=1", "-v", `VERBOSITY=${local ? "default" : "sqlstate"}`], { input: sql, label, showError: true });
  await run("docker", ["run", "-d", "--rm", "--name", name, "--network", "none", "--log-driver", "none", "--tmpfs", "/var/lib/postgresql/data:rw,size=2g", "-e", `POSTGRES_PASSWORD=${randomBytes(16).toString("hex")}`, image], { label: "criar o banco descartável", showError: true });
  try {
    for (let i = 0, ok = 0; ok < 3; i++) {
      if (i > 90) throw new Falha("O banco descartável não iniciou.");
      await new Promise((r) => setTimeout(r, 1000));
      ok = await psql("select 1", "iniciar").then(() => ok + 1, () => 0);
    }
    await psql("DROP SCHEMA IF EXISTS auth CASCADE; DROP SCHEMA IF EXISTS storage CASCADE;", "preparar");
    await psql("SET check_function_bodies = off;\n" + files["2-auth-storage.sql"].toString("utf8"), "restaurar estrutura de auth e storage");
    await restoreInto((sql, label) => psql(sql, label, "postgres"), files);
    return JSON.parse((await psql(FINGERPRINT, "conferir a cópia")).toString());
  } finally {
    await run("docker", ["rm", "-f", name], { label: "remover o banco descartável" }).catch(() =>
      console.error(`ATENÇÃO: remova o container ${name} (contém dados).`),
    );
  }
}

/** Compara a cópia restaurada com a origem; tolera só o que mudou durante a cópia. */
function compare(manifest, restored) {
  let bad = 0;
  let moving = 0;
  const { antes, depois } = manifest;
  for (const kind of ["estrutura", "tabelas"]) {
    for (const key of new Set([...Object.keys(antes[kind]), ...Object.keys(restored[kind])])) {
      const [a, d, r] = [antes, depois, restored].map((x) => JSON.stringify(x[kind][key]));
      if (r === a || r === d) continue;
      const n = (x) => x[kind][key]?.[0] ?? "ausente";
      const [low, high] = [Number(n(antes)), Number(n(depois))].sort((x, y) => x - y);
      // Só vale para dados, e só se a quantidade copiada couber entre o antes e o depois.
      const changed = kind === "tabelas" && a !== d && Number(n(restored)) >= low && Number(n(restored)) <= high;
      if (changed) moving++;
      else bad++;
      console.log(`  ${changed ? "MUDOU DURANTE A CÓPIA" : "DIFERENTE"} ${key}: origem ${n(antes)}, cópia ${n(restored)}`);
    }
  }
  const rows = Object.values(restored.tabelas).reduce((s, [c]) => s + Number(c), 0);
  console.log("  Estrutura: " + Object.entries(restored.estrutura).map(([k, [c]]) => `${c} ${k}`).join(", "));
  console.log(`  Dados: ${rows} registros em ${Object.keys(restored.tabelas).length} tabelas (${restored.tabelas["auth.users"][0]} usuários)`);
  if (bad) throw new Falha(`${bad} diferença(s). NÃO considere este backup recuperável.`);
  return moving;
}

async function open(path, pass) {
  closeTerminal();
  const raw = readFileSync(path);
  const expected = existsSync(path + ".sha256") ? readFileSync(path + ".sha256", "utf8").slice(0, 64) : null;
  if (expected && sha256(raw) !== expected) throw new Falha("O arquivo foi alterado: hash diferente do registrado.");
  const files = untar(gunzipSync(await decrypt(raw, pass)));
  const manifest = JSON.parse(files["manifesto.json"]);
  for (const [name, hash] of Object.entries(manifest.sha256))
    if (!files[name] || sha256(files[name]) !== hash) throw new Falha(`Conteúdo interno danificado: ${name}.`);
  console.log(`OK  arquivo íntegro e decifrado (${manifest.origem}, ${manifest.criado_em}, ${manifest.arquivos_storage} arquivos do Storage)`);
  return { files, manifest };
}

async function verify(path, pass) {
  const { files, manifest } = await open(path, pass);
  console.log("... restaurando num banco descartável, sem rede");
  const moving = compare(manifest, await restoreTest(files));
  console.log(
    moving
      ? `OK  RESTAURAÇÃO COMPROVADA, exceto ${moving} tabela(s) alteradas pelo uso durante a cópia. Rode "copiar" de novo em horário calmo.`
      : "OK  RESTAURAÇÃO COMPROVADA: a cópia é igual à origem.",
  );
}

/** Emergência. Recusa a produção atual e qualquer banco que já tenha dados. */
async function restore(path) {
  const target = new URL(await ask("Endereço do banco NOVO (Session pooler, sem a senha): ", "URL"));
  const ref = /^postgres\.([a-z]{20})$/.exec(target.username)?.[1];
  if (target.href.includes(projectId) || (!local && target.href.includes("127.0.0.1"))) throw new Falha("Este é o projeto de PRODUÇÃO atual. Restaure só num projeto novo.");
  if (!local && !ref) throw new Falha("Use o endereço do Session pooler (usuário postgres.<projeto>).");
  target.password = "";
  if (!local) target.searchParams.set("sslmode", "require");
  const password = await ask("Senha do banco NOVO: ", "SENHA_BANCO");
  const key = await ask("Chave secreta (service_role) do projeto NOVO: ", "CHAVE");
  const { files, manifest } = await open(path, await askPassphrase(false));
  const image = await postgresImage();
  const psql = (sql, label) =>
    run("docker", ["run", "--rm", "-i", "--log-driver", "none", "-e", "PGPASSWORD", image, "psql", target.href, "-qAtX", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=sqlstate"], { input: sql, label, showError: true, env: { PGPASSWORD: password } });
  const used = (await psql("select (select count(*) from pg_tables where schemaname = 'public') + (select count(*) from auth.users)", "conferir o destino")).toString().trim();
  if (used !== "0") throw new Falha("O banco de destino não está vazio. Nada foi alterado.");
  console.log("... restaurando");
  await restoreInto(psql, files);
  const api = local ? "http://127.0.0.1:54321" : `https://${ref}.supabase.co`;
  for (const a of JSON.parse(files["storage/indice.json"])) {
    const res = await fetch(`${api}/storage/v1/object/${[a.bucket, ...a.nome.split("/")].map(encodeURIComponent).join("/")}`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, apikey: key, "x-upsert": "true", "content-type": a.tipo ?? "application/octet-stream" },
      body: files[a.arquivo],
    });
    if (!res.ok) throw new Falha(`Banco restaurado, mas um arquivo do Storage respondeu ${res.status}.`);
  }
  const restored = JSON.parse((await psql(FINGERPRINT, "conferir")).toString());
  // auth/storage são do Supabase e podem ser de versão mais nova; o envio dos arquivos muda storage.objects.
  const diff = Object.keys(manifest.antes.tabelas).filter((t) => restored.tabelas[t]?.[0] !== manifest.antes.tabelas[t][0] && restored.tabelas[t]?.[0] !== manifest.depois.tabelas[t][0]);
  if (diff.length) throw new Falha(`Quantidade de registros diferente em: ${diff.join(", ")}.`);
  console.log(`OK  banco e ${manifest.arquivos_storage} arquivos restaurados. Siga docs/backup-e-recuperacao.md para religar o app.`);
}

async function backup() {
  const dir = resolve(process.env.BACKUP_DIR ?? join(homedir(), "backups-8020pace"));
  if ((dir + sep).startsWith(root + sep)) throw new Falha("A pasta de backup não pode ficar dentro do repositório.");
  await run("docker", ["info", "--format", "ok"], { label: "Docker (abra o Docker Desktop)" });
  console.log(`Origem: ${local ? "Supabase LOCAL (ensaio)" : `PRODUÇÃO (${projectId}), somente leitura`}\nDestino: ${dir}`);
  const pass = await askPassphrase(true);
  closeTerminal();

  console.log("... copiando");
  const antes = await fingerprintSource();
  const dump = (label, ...args) => supabase(["db", "dump", ...args], label);
  const roles = await dump("copiar papéis", "--role-only");
  const pub = await dump("copiar estrutura");
  const { managed, extras } = splitManaged((await dump("copiar auth/storage", "--schema", "auth,storage")).toString());
  const history = await dump("copiar histórico", "--schema", "supabase_migrations");
  const data = await dump("copiar dados", "--data-only", "--use-copy", "--schema", "public,auth,storage,supabase_migrations", ...INTERNAL.flatMap((t) => ["--exclude", t]));
  const storage = await fetchFiles();
  const depois = await fingerprintSource();

  const files = {
    "0-preparar.sql": Buffer.from(PREPARE),
    "1-roles.sql": roles,
    "2-auth-storage.sql": Buffer.from(managed),
    "3-public.sql": pub,
    "4-gatilhos-e-politicas.sql": Buffer.from(extras),
    "5-historico-migrations.sql": history,
    "6-dados.sql": data,
    ...storage.files,
  };
  const now = new Date();
  const manifest = {
    origem: local ? "local" : "produção",
    projeto: projectId,
    criado_em: now.toISOString(),
    arquivos_storage: storage.count,
    sha256: Object.fromEntries(Object.entries(files).map(([n, b]) => [n, sha256(b)])),
    antes,
    depois,
  };
  const sealed = await encrypt(gzipSync(tar({ "manifesto.json": Buffer.from(JSON.stringify(manifest)), ...files })), pass);
  const stamp = new Date(now - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 19).replace(/:/g, "-").replace("T", "_");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `8020pace_${local ? "ENSAIO" : "producao"}_${stamp}.tar.gz.gpg`);
  writeFileSync(path, sealed, { flag: "wx" });
  writeFileSync(path + ".sha256", `${sha256(sealed)}  ${basename(path)}\n`, { flag: "wx" });
  console.log(`OK  gravado: ${path} (${(sealed.length / 1024 / 1024).toFixed(1)} MB)`);
  await verify(path, pass);
}

try {
  if (mode === "copiar") await backup();
  else if (mode === "verificar" && rest[0] && !rest[0].startsWith("--")) await verify(resolve(rest[0]), await askPassphrase(false));
  else if (mode === "restaurar" && rest[0] && !rest[0].startsWith("--")) await restore(resolve(rest[0]));
  else throw new Falha("Uso: node scripts/backup/backup-db.mjs copiar | verificar <arquivo> | restaurar <arquivo>");
} catch (e) {
  // Erros inesperados saem sem a mensagem, que poderia citar conteúdo.
  console.error("\nFALHOU: " + (e instanceof Falha ? e.message : `erro interno (${e?.name}).`));
  if (local && !(e instanceof Falha)) console.error(e);
  process.exitCode = 1;
} finally {
  closeTerminal();
}
