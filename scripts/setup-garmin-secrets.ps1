# Cadastra de uma vez os 5 secrets da Garmin no Worker de producao.
# Nenhum valor e gravado em disco nem mostrado na tela. NAO publica codigo, mas o
# Cloudflare cria na hora uma versao nova do Worker, com o MESMO codigo do ar.
# Rode voce mesmo, fora do Claude Code:
#   powershell -ExecutionPolicy Bypass -File scripts\setup-garmin-secrets.ps1
# -Teste: usa valores ficticios e NAO envia nada.
# (Sem acentos de proposito: o PowerShell 5.1 os le errado em arquivos UTF-8.)
param([switch]$Teste)
$ErrorActionPreference = "Stop"
$OutputEncoding = New-Object System.Text.ASCIIEncoding
Set-Location (Split-Path $PSScriptRoot -Parent)
$worker = "tanstack-start-app"
# Garante que os logs do Wrangler omitam os valores, mesmo se alguem mudou isso.
$env:WRANGLER_LOG_SANITIZE = "true"; $env:WRANGLER_LOG = "log"
$env:WRANGLER_SEND_METRICS = "false"; $env:DO_NOT_TRACK = "1"

function Read-Secret($label) {
  $value = Read-Host $label -AsSecureString
  $plain = (New-Object System.Net.NetworkCredential("", $value)).Password.Trim()
  if ($plain -notmatch '^[\x21-\x7E]{8,}$') { throw "$label vazio ou com caracteres invalidos. Nada foi enviado." }
  $plain
}
function New-RandomBytes {
  $bytes = New-Object byte[] 32
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  $rng.GetBytes($bytes); $rng.Dispose()
  , $bytes
}
function Find-AthleteId($email) {
  if ($email -notmatch '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$') { throw "E-mail invalido. Nada foi enviado." }
  $sql = "select u.id from auth.users u join public.students s on s.user_id = u.id where lower(u.email) = lower('$email')"
  $out = (npx --no-install supabase db query --linked -o json $sql) -join "`n"
  if ($LASTEXITCODE -ne 0) { throw "Nao consegui consultar o Supabase. Nada foi enviado." }
  $ids = @([regex]::Matches($out, '"id":\s*"([0-9a-f-]{36})"') | ForEach-Object { $_.Groups[1].Value })
  if ($ids.Count -ne 1) { throw "Esse e-mail nao tem cadastro de ATLETA no sistema. Nada foi enviado." }
  $ids[0]
}

Write-Host "Conferindo o Cloudflare..."
$existing = (npx --no-install wrangler secret list --name $worker) -join "`n"
if ($LASTEXITCODE -ne 0) { throw "Nao consegui consultar o Cloudflare. Nada foi enviado." }
if ($existing -notmatch 'SUPABASE_SERVICE_ROLE_KEY') { throw "Este nao parece ser o Worker do 8020Pace. Nada foi enviado." }
if ($existing -match 'GARMIN_TOKEN_KEYS') {
  throw "GARMIN_TOKEN_KEYS ja existe; troca-la desconectaria atletas. Nada foi enviado."
}

if ($Teste) {
  $clientId = "cliente-ficticio"; $clientSecret = "segredo-ficticio"
  try { Find-AthleteId "ninguem@example.test" | Out-Null; throw "falha no teste" }
  catch { Write-Host "Teste da busca: $($_.Exception.Message)" }
  $athleteId = "00000000-0000-0000-0000-000000000000"
} else {
  $athleteId = Find-AthleteId (Read-Host "E-mail da sua conta de ATLETA no 8020Pace").Trim()
  Write-Host "Conta de atleta encontrada."
  $clientId = Read-Secret "Client ID da Garmin (nao aparece ao colar)"
  $clientSecret = Read-Secret "Client Secret da Garmin (nao aparece ao colar)"
}
$webhookKey = [BitConverter]::ToString((New-RandomBytes)).Replace("-", "").ToLower()
$json = [ordered]@{
  GARMIN_CLIENT_ID     = $clientId
  GARMIN_CLIENT_SECRET = $clientSecret
  GARMIN_TEST_USER_IDS = $athleteId
  GARMIN_TOKEN_KEYS    = "1:" + [Convert]::ToBase64String((New-RandomBytes))
  GARMIN_WEBHOOK_KEY   = $webhookKey
} | ConvertTo-Json -Compress

if ($Teste) {
  $json | node -e "const o=JSON.parse(require('fs').readFileSync(0,'utf8'));for(const k in o)console.log(k,o[k].length)"
  Write-Host "Teste concluido. Nada foi enviado."
  exit
}
Write-Host "Destino: Worker $worker (app.8020pace.com.br), PRODUCAO. Serao criados 5 secrets GARMIN_*."
$answer = ""
while ($answer.Trim() -notin "enviar", "cancelar") { $answer = [string](Read-Host "Digite enviar para confirmar, ou cancelar") }
if ($answer.Trim() -eq "cancelar") { throw "Cancelado. Nada foi enviado." }
$json | npx --no-install wrangler secret bulk --name $worker
if ($LASTEXITCODE -ne 0) { throw "O Cloudflare recusou o envio. Me mande so o texto do erro." }

$base = "https://app.8020pace.com.br/api/integrations/garmin/webhooks/$webhookKey"
Set-Clipboard "Garmin webhooks (tratar como senha)`r`nDeregistrations: $base/deregistrations`r`nUser Permissions: $base/permissions"
Write-Host ""
Write-Host "PRONTO. As 2 URLs dos webhooks estao copiadas: cole AGORA no seu gerenciador de senhas."
Read-Host "Depois de guardar, aperte Enter para limpar a area de transferencia" | Out-Null
Set-Clipboard " "
