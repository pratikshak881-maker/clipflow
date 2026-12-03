# Restores a CLIPFLOW database backup. DESTRUCTIVE: replaces current database contents.
# Usage: .\scripts\restore.ps1 -File backups\clipflow-YYYYMMDD-HHMMSS.dump -Force
param(
  [Parameter(Mandatory = $true)][string]$File,
  [switch]$Force
)
# docker writes progress to stderr, so failures are detected through exit codes instead.
$ErrorActionPreference = "Continue"
Set-Location (Split-Path $PSScriptRoot -Parent)

if (-not (Test-Path $File)) { throw "Backup file not found: $File" }
if (-not $Force) { throw "This replaces all current data. Re-run with -Force to confirm." }

docker compose stop api frontend 2>$null
docker compose cp $File db:/tmp/restore.dump 2>$null
if ($LASTEXITCODE -ne 0) { throw "docker cp failed" }
docker compose exec -T db sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --no-owner /tmp/restore.dump'
$restoreExit = $LASTEXITCODE
docker compose exec -T db rm -f /tmp/restore.dump
docker compose up -d api frontend 2>$null
if ($restoreExit -ne 0) { Write-Warning "pg_restore reported issues (exit $restoreExit); verify the data." } else { Write-Host "Restore complete." }
