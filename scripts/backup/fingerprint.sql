-- Impressão digital do banco: só contagens e hashes, nenhum dado. Somente leitura.
-- O CASE fixa search_path e fuso antes do cálculo, para origem e cópia escreverem igual.
SELECT CASE WHEN set_config('search_path', 'pg_catalog', true) IS NOT NULL
             AND set_config('TimeZone', 'UTC', true) IS NOT NULL THEN (SELECT json_build_object(
  'tabelas', (
    SELECT json_object_agg(n, json_build_array(x->>0, x->>1) ORDER BY n) FROM (
      SELECT t.schemaname || '.' || t.tablename AS n,
        json_build_array(
          (xpath('/row/c/text()', d))[1]::text,
          (xpath('/row/h/text()', d))[1]::text) AS x
      FROM pg_tables t
      CROSS JOIN LATERAL query_to_xml(format(
        'SELECT count(*) AS c, COALESCE(md5(string_agg(md5(r::text), '''' ORDER BY md5(r::text) COLLATE "C")), ''vazia'') AS h FROM %I.%I r',
        t.schemaname, t.tablename), false, true, '') AS d
      WHERE (t.schemaname IN ('public', 'auth') OR (t.schemaname, t.tablename) IN
             (('storage', 'buckets'), ('storage', 'objects'), ('supabase_migrations', 'schema_migrations')))
        AND (t.schemaname, t.tablename) <> ('auth', 'schema_migrations')) q),
  'estrutura', (
    SELECT json_object_agg(k, json_build_array(c, h) ORDER BY k) FROM (
      SELECT k, count(*) AS c, md5(string_agg(md5(v), '' ORDER BY md5(v) COLLATE "C")) AS h FROM (
        SELECT 'colunas' AS k, concat_ws('|', table_schema, table_name, column_name, udt_schema, udt_name, is_nullable, column_default) AS v
          FROM information_schema.columns WHERE table_schema IN ('public', 'auth', 'storage')
        UNION ALL SELECT 'restrições', concat_ws('|', conrelid::regclass, conname, pg_get_constraintdef(oid))
          FROM pg_constraint WHERE connamespace::regnamespace::text IN ('public', 'auth', 'storage') AND contype <> 'n'
        UNION ALL SELECT 'índices', indexdef FROM pg_indexes WHERE schemaname IN ('public', 'auth', 'storage')
        UNION ALL SELECT 'funções', concat_ws('|', oid::regprocedure, prosecdef, proconfig, md5(replace(prosrc, E'\r', '')))
          FROM pg_proc WHERE pronamespace::regnamespace::text IN ('public', 'auth', 'storage')
        UNION ALL SELECT 'gatilhos', concat_ws('|', tgenabled, pg_get_triggerdef(oid)) FROM pg_trigger
          WHERE NOT tgisinternal AND tgrelid::regclass::text ~ '^(public|auth|storage)\.'
        UNION ALL SELECT 'políticas RLS', concat_ws('|', schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check)
          FROM pg_policies WHERE schemaname IN ('public', 'auth', 'storage')
        UNION ALL SELECT 'tabelas com RLS', concat_ws('|', oid::regclass, relrowsecurity, relforcerowsecurity)
          FROM pg_class WHERE relkind = 'r' AND relnamespace::regnamespace::text IN ('public', 'auth', 'storage')
        UNION ALL SELECT 'permissões de tabela', concat_ws('|', c.oid::regclass, a.grantee::regrole, a.privilege_type)
          FROM pg_class c, aclexplode(c.relacl) a WHERE a.grantee <> 0 AND c.relkind IN ('r', 'v', 'S') AND c.relnamespace::regnamespace::text = 'public'
        UNION ALL SELECT 'permissões de coluna', concat_ws('|', at.attrelid::regclass, at.attname, a.grantee::regrole, a.privilege_type)
          FROM pg_attribute at JOIN pg_class c ON c.oid = at.attrelid, aclexplode(at.attacl) a
          WHERE a.grantee <> 0 AND c.relnamespace::regnamespace::text = 'public'
        UNION ALL SELECT 'permissões de função', concat_ws('|', p.oid::regprocedure, CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END)
          FROM pg_proc p, aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a WHERE p.pronamespace::regnamespace::text = 'public'
        UNION ALL SELECT 'enums', concat_ws('|', t.oid::regtype, e.enumsortorder, e.enumlabel)
          FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typnamespace::regnamespace::text IN ('public', 'auth', 'storage')
      ) i GROUP BY k) g)
)) END AS fp
