# Gera uma chave nova para os webhooks da Garmin e copia as 2 URLs, uma de cada vez,
# para colar em https://apis.garmin.com/tools/endpoints. As URLs antigas param de valer.
# So troca GARMIN_WEBHOOK_KEY: as conexoes dos atletas continuam funcionando.
# Rode voce mesmo, fora do Claude Code:
#   powershell -ExecutionPolicy Bypass -File scripts\new-garmin-webhook-key.ps1
# -Teste: NAO envia nada nem mexe na area de transferencia. (Sem acentos: PowerShell 5.1.)
param([switch]$Teste)
$ErrorActionPreference = "Stop"
$OutputEncoding = New-Object System.Text.ASCIIEncoding
Set-Location (Split-Path $PSScriptRoot -Parent)
$worker = "tanstack-start-app"
$env:WRANGLER_LOG_SANITIZE = "true"; $env:WRANGLER_LOG = "log"
$env:WRANGLER_SEND_METRICS = "false"; $env:DO_NOT_TRACK = "1"

Write-Host "Conferindo o Cloudflare..."
$existing = (npx --no-install wrangler secret list --name $worker) -join "`n"
if ($LASTEXITCODE -ne 0) { throw "Nao consegui consultar o Cloudflare. Nada foi enviado." }
if ($existing -notmatch 'GARMIN_TOKEN_KEYS') { throw "Rode antes o setup-garmin-secrets.ps1. Nada foi enviado." }

$bytes = New-Object byte[] 32
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
$rng.GetBytes($bytes); $rng.Dispose()
$key = [BitConverter]::ToString($bytes).Replace("-", "").ToLower()
$json = @{ GARMIN_WEBHOOK_KEY = $key } | ConvertTo-Json -Compress
$base = "https://app.8020pace.com.br/api/integrations/garmin/webhooks/$key"

if ($Teste) {
  $json | node -e "const o=JSON.parse(require('fs').readFileSync(0,'utf8'));for(const k in o)console.log(k,/^[0-9a-f]{64}$/.test(o[k]))"
  Write-Host "Teste concluido. Nada foi enviado."
  exit
}
$answer = ""
while ($answer.Trim() -notin "enviar", "cancelar") { $answer = [string](Read-Host "Digite enviar para gerar as URLs novas, ou cancelar") }
if ($answer.Trim() -eq "cancelar") { throw "Cancelado. Nada foi enviado." }
$json | npx --no-install wrangler secret bulk --name $worker
if ($LASTEXITCODE -ne 0) { throw "O Cloudflare recusou o envio. Me mande so o texto do erro." }

Write-Host ""
Set-Clipboard "$base/deregistrations"
Read-Host "1 de 2: URL copiada. No site da Garmin, cole com Ctrl+V na linha DEREGISTRATIONS. Depois aperte Enter aqui" | Out-Null
Set-Clipboard "$base/permissions"
Read-Host "2 de 2: URL copiada. Cole com Ctrl+V na linha USER PERMISSIONS CHANGE e salve no site. Depois aperte Enter aqui" | Out-Null
Set-Clipboard " "
Write-Host "PRONTO. Confira no site se as duas linhas ficaram salvas."
