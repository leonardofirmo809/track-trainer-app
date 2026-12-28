# Publicar: diagnóstico, integridade e revisão de corridas

Roteiro da branch `feat/garmin-diagnostico`. **Nada aqui foi executado em produção.** Cada etapa
marcada com 🔒 só começa com autorização do responsável, dada na hora.

Ordem: backup → banco → app → testes com a conta de teste. O banco vem antes porque a versão nova
do app não grava corridas sem ele. A versão que está no ar funciona com o banco novo (ensaiado).

## Regras durante a publicação

- Comandos no PowerShell, na pasta principal do projeto, um de cada vez.
- Use sempre `npx --no-install supabase`: é a CLI fixada no projeto (2.107). Sem isso, em outra
  pasta, o `npx` baixa a versão 3, em que `--linked` virou `--remote`.
- Nunca use `--include-all`, `db reset` nem `migration repair` na ida.
- As consultas trazem só contagens. Não abra o conteúdo das corridas.
- Escolha um horário calmo e evite o minuto 17 de cada hora (manutenção automática).

## 1. Antes (não muda nada)

1. **Backup**, pelo responsável, fora do Claude Code (`docs/backup-e-recuperacao.md`):
   `node scripts/backup/backup-db.mjs copiar`. Só siga com `OK  RESTAURAÇÃO COMPROVADA`.
2. **Código:** `git status -sb` mostra a branch certa e nenhum arquivo versionado alterado.
3. **Build:** `npm run build`. Precisa terminar com `verify-prod-bundle: OK`.
4. **Versão no ar:** `npx --no-install wrangler deployments status`. Anote o id: é o **destino da
   volta**. O último registrado é `51fb027d`; se for outro, descubra o motivo antes de seguir.
5. **Migrations pendentes:** `npx --no-install supabase db push --linked --dry-run`. Precisa listar
   exatamente estas três, nesta ordem. Qualquer outra: pare.
   - `20261228120000_garmin_diagnostics.sql`
   - `20261228150000_garmin_activity_integrity.sql`
   - `20261228180000_garmin_run_review.sql`
6. **Contagem de antes:** salve num arquivo, rode com
   `npx --no-install supabase db query --linked -f <arquivo>` e anote:

```sql
SELECT (SELECT count(*) FROM garmin_activities) AS corridas,
       (SELECT count(*) FROM garmin_run_links) AS vinculos,
       (SELECT count(*) FROM garmin_workout_sends) AS envios;
```

`npm run check:supabase` acusa diferença em `types.ts`, que não inclui as tabelas da Garmin. É
antigo e não impede a publicação; vale a parte das migrations.

## 2. Banco 🔒

`npx --no-install supabase db push --linked`

As três só criam objetos e acrescentam colunas; nenhuma corrida é alterada ou apagada. Se der erro,
não repita: rode `npx --no-install supabase migration list --linked` para ver o que entrou. O app no
ar continua funcionando enquanto se investiga.

Confira antes de publicar o app:

```sql
SELECT (SELECT count(*) FROM garmin_activities) AS corridas,
       (SELECT count(*) FROM garmin_run_links) AS vinculos,
       (SELECT count(*) FROM garmin_workout_sends) AS envios,
       (SELECT count(*) FROM garmin_runs) AS na_visao,
       (SELECT count(*) FROM garmin_activities a JOIN garmin_runs r USING (user_id, summary_id)
         WHERE NOT r.counted OR (a.distance_meters, a.duration_seconds, a.local_date)
           IS DISTINCT FROM (r.distance_meters, r.duration_seconds, r.local_date)) AS mudaram;
```

Esperado: `corridas`, `vinculos` e `envios` iguais ou maiores que antes (pode ter chegado algo no
intervalo; menor só se alguém desconectou), `na_visao` = `corridas` e `mudaram` = 0.

```sql
SELECT count(*) AS acessos_indevidos
FROM unnest(ARRAY['garmin_send_log', 'garmin_activity_issues', 'garmin_run_choices',
  'garmin_run_decisions', 'garmin_runs']) AS t, unnest(ARRAY['anon', 'authenticated']) AS r
WHERE has_table_privilege(r, 'public.' || t, 'SELECT, INSERT, UPDATE, DELETE');
```

Esperado: 0. **Se algo não bater, não publique o app.**

## 3. App 🔒

1. `npx --no-install wrangler deploy` e anote o id novo.
2. Espere uns 2 minutos: a versão antiga ainda atende parte dos acessos.
3. Com login de treinador, de aluno e de corredor, abra painel, Calendário, Resultados e
   `/resultados/revisar`. Os totais das últimas 4 semanas devem ser os de antes.

## 4. Testes com a conta de teste

Quem corre e mexe no Garmin Connect é o responsável. Faça um de cada vez.

| # | O que fazer | O que deve acontecer |
|---|---|---|
| 1 | Correr com o relógio e sincronizar | A corrida aparece uma vez e se liga ao treino do dia, se só houver um |
| 2 | Editar a distância dela no Garmin Connect | O valor editado passa a valer, sem duplicar |
| 3 | Editar a distância de novo | Surge "Duas versões"; até escolher, vale a menor distância |
| 4 | Escolher a primeira versão | Resultados e calendário mudam juntos |
| 5 | Editar mais uma vez | A escolha fica; surge uma nova pergunta |
| 6 | Criar à mão uma corrida quase igual, no mesmo horário | Surge "Corrida repetida?" |
| 7 | Ficar com uma e depois desfazer | O volume cai e volta ao que era |
| 8 | Enviar um treino da planilha ao relógio | O treino chega como antes |

O teste 3 depende de a Garmin mandar um aviso a cada edição. Se nada chegar, anote: não é motivo
para voltar atrás. Depois de cada teste, dá para conferir só as contagens:

```sql
SELECT 'dúvida' AS o_que, kind AS tipo, state AS situacao, count(*)
FROM garmin_activity_issues GROUP BY 2, 3
UNION ALL
SELECT 'decisão', decision, CASE WHEN undone_at IS NULL THEN 'vale' ELSE 'desfeita' END, count(*)
FROM garmin_run_decisions GROUP BY 2, 3 ORDER BY 1, 2, 3;

SELECT kind, status, count(*), sum(handled) AS aproveitados, max(duration_ms) AS maior_ms
FROM garmin_webhook_log WHERE received_at > now() - interval '1 day' GROUP BY 1, 2 ORDER BY 1, 2;
```

Repita a segunda no dia seguinte. Só libere mais atletas depois dos oito testes.

## 5. Voltar atrás

**Volte se:** telas não abrirem; corridas sumirem ou os totais antigos mudarem sem decisão; avisos
da Garmin com resposta 500 repetida; alguém vir dados de outra pessoa.

**Não volte por** texto, aparência ou uma dúvida inesperada: corrija e publique de novo.

### Voltar só o app 🔒 (o normal)

`npx --no-install wrangler rollback <id anotado no passo 1.4>`

O banco fica como está. Ensaiado: a versão antiga recebe corridas, grava, liga e lê os vínculos com
o banco novo, e as decisões continuam guardadas. Enquanto ela estiver no ar, a tela de revisão some,
as corridas não contadas voltam a contar e a última versão recebida sobrescreve a anterior.
Publicando a nova outra vez, as decisões voltam a valer.

### Desfazer o banco 🔒 (só em último caso)

Apaga para sempre as decisões, o histórico, as dúvidas e o registro de envios; as corridas ficam. Só
depois de voltar o app e fazer outro backup. Rode, nesta ordem, os arquivos de `supabase/rollback`:
`20261228180000`, `20261228150000`, `20261228120000`, cada um seguido do
`migration repair --linked --status reverted <número>` que está no próprio arquivo.

## Registro

| Etapa | Data e hora | Resultado | Quem autorizou |
|---|---|---|---|
| Backup | | | |
| Versão anterior | | | |
| Banco | | | |
| Versão nova | | | |
| Testes 1 a 8 | | | |
