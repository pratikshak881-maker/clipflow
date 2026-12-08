#!/usr/bin/env bash
# Nightly database backup (keeps the newest 14). Copy the backups/ folder off the VM as well.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
COMPOSE="docker compose -f docker-compose.yml -f docker-compose.prod.yml"
mkdir -p backups
STAMP="$(date +%Y%m%d-%H%M%S)"
TARGET="backups/clipflow-$STAMP.dump"
$COMPOSE exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$TARGET"
if [ ! -s "$TARGET" ]; then
  rm -f "$TARGET"
  echo "Backup failed: empty dump" >&2
  exit 1
fi
echo "Backup written: $TARGET"
ls -1t backups/clipflow-*.dump | tail -n +15 | xargs -r rm -f
