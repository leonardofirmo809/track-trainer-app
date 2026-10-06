# Configuração de ambiente do Supabase — arquitetura definitiva

## Incidente que motivou isto (2026-09-01)

`src/integrations/supabase/client.ts` (browser) resolvia a URL/key do
Supabase por uma cadeia de 4 fontes concorrentes (`import.meta.env.VITE_*`
→ um arquivo hardcoded → `window.__ENV__` runtime → `process.env`). Isso
causou, na mesma tarde:

1. Produção apontando para `127.0.0.1:54321` — `.env.local` (local, nunca
   commitado) estava presente na máquina no momento de um `npm run build`
   para deploy, e `import.meta.env.VITE_SUPABASE_URL` (1ª prioridade da
   cadeia antiga) venceu com o valor local.
2. Depois, com a cadeia invertida para priorizar `window.__ENV__`, produção
   passou a acusar "Missing Supabase environment variable(s)" — não porque
   a variável estivesse ausente no Cloudflare (nunca esteve — confirmado
   repetidamente via curl e fetch direto), mas por um comportamento opaco e
   difícil de depurar especificamente em navegação real de navegador.
3. Comportamento diferente entre `curl`, `fetch()` no navegador e navegação
   real — sintoma claro de que a fonte de verdade dependia de runtime/rede
   em vez de ser decidida uma única vez, em build time.

## Arquitetura atual (uma fonte por lado, decidida em build time)

```
┌─────────────┐     VITE_SUPABASE_URL          ┌──────────────┐
│   BROWSER   │ ◄── VITE_SUPABASE_PUBLISHABLE_KEY │ .env.production│ (commitado, público)
│ client.ts   │     import.meta.env.VITE_*      │ ou .env.development.local│ (gitignored)
└─────────────┘     resolvido em BUILD TIME     └──────────────┘

┌─────────────┐     SUPABASE_URL                ┌──────────────┐
│   SERVER    │ ◄── SUPABASE_PUBLISHABLE_KEY     │ Cloudflare   │
│ (Worker)    │ ◄── SUPABASE_SERVICE_ROLE_KEY    │ env vars/    │
│ client.server.ts, auth-middleware.ts           │ secrets      │
└─────────────┘     process.env, RUNTIME         └──────────────┘
```

- **Browser** (`src/integrations/supabase/client.ts`): usa **somente**
  `import.meta.env.VITE_SUPABASE_URL` / `VITE_SUPABASE_PUBLISHABLE_KEY`.
  Nenhum fallback em cadeia, nenhuma dependência de runtime. Se ausente,
  lança erro explícito na hora — nunca resolve silenciosamente para o
  ambiente errado. `window.__ENV__` foi removido — nada mais depende dele.
- **Server** (`client.server.ts`, `auth-middleware.ts`): usa **somente**
  `process.env.SUPABASE_URL` / `SUPABASE_PUBLISHABLE_KEY` /
  `SUPABASE_SERVICE_ROLE_KEY`, populado pelo Cloudflare Worker em runtime
  (vars/secrets do `wrangler`). Nunca lê `VITE_*`. `SUPABASE_SERVICE_ROLE_KEY`
  nunca é importado por nenhum arquivo que vai para o bundle do cliente.

Os dois lados nunca se misturam: browser nunca lê `process.env`, server
nunca lê `import.meta.env.VITE_*`.

## Arquivos de ambiente

| Arquivo | Uso | Git | Precedência Vite (`vite build`, modo padrão = production) |
|---|---|---|---|
| `.env.production` | Build de produção (`npm run build`) | **Commitado** — só valores públicos (URL + publishable key, nunca service_role) | Mais alta entre os arquivos de env — vence `.env.local`/`.env.development.local` automaticamente, mesmo que existam na máquina |
| `.env.development.local` | `npm run dev` / `npm run build:dev` (Supabase local) | Gitignored | Usada apenas em modo `development` |

**Não existe mais `.env.local` para Supabase.** Isso elimina a classe
inteira de bug: um build de produção nunca mais pode ser contaminado por
configuração local, porque não há mais nenhum arquivo local com prioridade
maior que `.env.production` para esse modo — é a própria ordem de carga do
Vite que garante isso, não a memória de quem roda o build.

## Guard obrigatório

`scripts/verify-prod-bundle.mjs` roda **automaticamente** como parte de
`npm run build` (não é um passo separado, não depende de ninguém lembrar).
Ele falha o build se:

- `.env.production` não existir, ou faltar `VITE_SUPABASE_URL`/`VITE_SUPABASE_PUBLISHABLE_KEY`;
- `VITE_SUPABASE_URL` apontar para `localhost`/`127.0.0.1`;
- o project ref não for `eyivvedcwecrgpuijoyy`;
- o bundle gerado não contiver o host de produção esperado (sinal de que o Vite não carregou `.env.production`);
- o bundle contiver a URL local de dev (lida de `.env.development.local`) — sinal de que a precedência inverteu por algum motivo;
- o bundle contiver `service_role`/`SUPABASE_SERVICE_ROLE_KEY` em qualquer lugar.

`npm run build:dev` (modo development) **não** roda esse guard — é
esperado que aponte para `127.0.0.1:54321`.

## Ao adicionar uma nova variável pública de frontend

Prefixe com `VITE_`, adicione em `.env.production` (valor real, commitado)
e em `.env.development.local` (valor local). Nunca em `.env.local`.

## Ao adicionar uma variável de servidor (nunca pública)

Sem prefixo `VITE_`. Configure via `wrangler secret put`/vars do
Cloudflare para produção, e `.dev.vars` (gitignored, já coberto pelo
`.gitignore` existente) para desenvolvimento local do Worker.
