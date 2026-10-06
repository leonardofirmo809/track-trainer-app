#!/usr/bin/env node
/**
 * Diagnóstico somente-leitura: existe hoje algum user_id com mais de um
 * vínculo em company_members? A migration
 * 20260901123000_company_members_user_id_unique_index.sql cria um
 * UNIQUE INDEX em company_members(user_id) e ABORTA sozinha se encontrar
 * duplicatas — mas rode este script primeiro para ver o estado atual sem
 * sequer tentar aplicar a migration, e decidir como resolver antes.
 *
 * Nunca escreve nada. Não aceita --fix.
 *
 * Requer (nunca hardcode — leia do ambiente):
 *   SUPABASE_URL
 *   SUPABASE_SERVICE_ROLE_KEY
 *
 * Uso:
 *   node scripts/check-company-members-duplicates.mjs
 */
import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
  console.error("Missing env vars. Required: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY");
  process.exit(1);
}

const supabaseAdmin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

console.log(`Verificando duplicatas em company_members.user_id em ${SUPABASE_URL} (somente leitura)…\n`);

// PostgREST não expõe GROUP BY/HAVING diretamente — busca todas as linhas
// (company_id, user_id, role) e agrupa em memória. company_members é uma
// tabela pequena (uma linha por vínculo empresa-treinador), não paginamos.
const { data, error } = await supabaseAdmin
  .from("company_members")
  .select("user_id, company_id, role, created_at")
  .order("user_id", { ascending: true });

if (error) {
  console.error("Falha ao consultar company_members:", error.message);
  process.exit(1);
}

const byUser = new Map();
for (const row of data ?? []) {
  if (!byUser.has(row.user_id)) byUser.set(row.user_id, []);
  byUser.get(row.user_id).push(row);
}

const duplicates = [...byUser.entries()].filter(([, rows]) => rows.length > 1);

if (duplicates.length === 0) {
  console.log(`OK — nenhuma duplicata encontrada em ${byUser.size} usuário(s) com vínculo de empresa.`);
  console.log("A migration do índice único (20260901123000_company_members_user_id_unique_index.sql) pode ser aplicada com segurança.");
  process.exit(0);
}

console.log(`ENCONTRADAS DUPLICATAS: ${duplicates.length} usuário(s) com mais de um vínculo em company_members.\n`);
console.log("NÃO aplique a migration do índice único até resolver isto manualmente.\n");
for (const [userId, rows] of duplicates) {
  console.log(`- user_id ${userId}: ${rows.length} vínculos`);
  for (const r of rows) {
    console.log(`    company_id=${r.company_id}  role=${r.role}  created_at=${r.created_at}`);
  }
}
process.exit(1);
