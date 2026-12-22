# Backup e recuperação do banco

Rode tudo **fora do Claude Code**, num PowerShell comum, com o Docker Desktop aberto.
Nunca cole senhas, chaves ou o conteúdo de um backup num chat de IA.

## Fazer um backup

```powershell
cd "$HOME\track-trainer-app"
node scripts/backup/backup-db.mjs copiar
```

1. Guarde **antes** uma senha nova, de 16 caracteres ou mais, no gerenciador de senhas: sem
   ela, ninguém recupera o backup. O script a pede duas vezes (criar e confirmar), e nada
   aparece enquanto você digita. Para colar, use o botão direito do mouse.
2. Espere a linha `OK  RESTAURAÇÃO COMPROVADA`. Se aparecer `FALHOU`, não conte com esse arquivo.
3. Copie o `.gpg` e o `.sha256` para um segundo lugar (HD externo ou nuvem).

Os arquivos ficam em `backups-8020pace`, na sua pasta de usuário, com data e hora no nome.
A produção só é lida. No disco fica apenas o arquivo cifrado (AES-256); a prova de
restauração usa um banco descartável, em memória e sem rede.

Para conferir um backup antigo (faça todo mês):
`node scripts/backup/backup-db.mjs verificar "<arquivo.gpg>"`

## O que está coberto

| Coberto | Não coberto: guarde ou refaça à parte |
|---|---|
| Schema public: tabelas, registros, funções, gatilhos, RLS e permissões | Configurações do painel do Supabase: Auth (URLs, provedores, SMTP, modelos de e-mail), limites |
| Usuários, senhas (hash), identidades e sessões | Chaves de API e segredo JWT: o projeto novo tem outros |
| Storage: buckets, políticas e arquivos | Secrets do Worker no Cloudflare |
| Histórico de migrations | Domínio/DNS e a logo no R2 |

Sem o `GARMIN_TOKEN_KEYS` original, os tokens Garmin guardados não abrem: os atletas
precisam conectar de novo.

## Emergência

**Não restaure por cima da produção.** O comando recusa o projeto atual e qualquer banco
que não esteja vazio.

1. Pare e avalie. Se só alguns registros se perderam, restaure num projeto novo e copie de
   volta apenas o que falta. Faça antes um backup do estado atual, mesmo danificado.
2. Crie um projeto novo no Supabase, com Postgres 17 e na mesma região. Anote a senha do banco.
3. Em **Connect**, copie o endereço do **Session pooler**. Apague dele a senha (`:[YOUR-PASSWORD]`).
4. Rode e responda às perguntas (endereço, senha do banco, chave `service_role`, senha do backup):
   ```powershell
   node scripts/backup/backup-db.mjs restaurar "<arquivo.gpg>"
   ```
5. Refaça no painel as configurações de Auth: URL do site, URLs de retorno, SMTP e modelos.
6. Aponte o app para o projeto novo: `VITE_SUPABASE_URL` e `VITE_SUPABASE_PUBLISHABLE_KEY` em
   `.env.production`; `project_id` em `supabase/config.toml`; no Worker, os secrets
   `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` e `SUPABASE_SERVICE_ROLE_KEY`. O endereço antigo
   também é conferido em `scripts/verify-prod-bundle.mjs`.
7. As logos dos treinadores são guardadas com o endereço completo do projeto antigo
   (`profiles.brand_logo_url`): troque o endereço antes de desligá-lo.
8. Teste login, alunos e planilhas antes de publicar. Todos precisarão entrar de novo;
   as senhas continuam as mesmas.

### Abrir o arquivo sem o script

No Git Bash: `gpg -d arquivo.tar.gz.gpg | tar xz -C pasta-segura`. Isso grava dados pessoais
**sem proteção** no disco; use só se o script não funcionar e apague a pasta depois.
A ordem é 0, 1, 3, 4, 5, 6. O arquivo 2 só serve para bancos sem auth/storage.
