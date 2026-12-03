# Creates a timestamped backup of the CLIPFLOW database (and optionally uploaded media).
# Usage: .\scripts\backup.ps1 [-OutputDir backups] [-IncludeMedia] [-Keep 14]
param(
  [string]$OutputDir = "backups",
  [switch]$IncludeMedia,
  [int]$Keep = 14
)
# docker writes progress to stderr, so failures are detected through exit codes instead.
$ErrorActionPreference = "Continue"
Set-Location (Split-Path $PSScriptRoot -Parent)

$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
New-Item -ItemType Directory -Force $OutputDir | Out-Null
$target = Join-Path $OutputDir "clipflow-$stamp.dump"

docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc -f /tmp/clipflow.dump'
if ($LASTEXITCODE -ne 0) { throw "pg_dump failed" }
docker compose cp db:/tmp/clipflow.dump $target 2>$null
if ($LASTEXITCODE -ne 0) { throw "docker cp failed" }
docker compose exec -T db rm -f /tmp/clipflow.dump
if (-not (Test-Path $target) -or (Get-Item $target).Length -eq 0) { throw "Backup file is missing or empty" }
Write-Host "Database backup: $target ($([math]::Round((Get-Item $target).Length / 1KB)) KB)"

if ($IncludeMedia) {
  $mediaTarget = Join-Path $OutputDir "clipflow-$stamp-uploads"
  docker compose cp api:/app/uploads $mediaTarget 2>$null
  Write-Host "Media backup: $mediaTarget"
}

Get-ChildItem $OutputDir -Filter "clipflow-*.dump" | Sort-Object LastWriteTime -Descending |
  Select-Object -Skip $Keep | Remove-Item -Force
