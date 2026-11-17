#!/usr/bin/env bash
# Back up the world database from the running container into deploy/backups/ (keeps the last 14).
# Cron (daily at 04:17):  17 4 * * * /home/hamlet/auto_ai/deploy/backup.sh >> /home/hamlet/hamlet-backup.log 2>&1
set -euo pipefail
cd "$(dirname "$0")"
KEEP="${BACKUP_KEEP:-14}"
docker compose exec -T hamlet node deploy/backup.mjs /app/backups "$KEEP"
