#!/usr/bin/env bash
# Copy the server's nightly backups to this computer, so losing the server doesn't lose Murmel.
# Usage: deploy/pull-backups.sh user@host [local_dir]
# Safe to run as often as you like: it only copies new files and keeps the newest KEEP_LOCAL locally.
# Scheduled on Windows by deploy/schedule-pull-backups.ps1 (every 6 hours, at logon and on unlock, catching up missed runs).
set -uo pipefail

REMOTE="${1:?usage: pull-backups.sh user@host [local_dir]}"
DEST="${2:-$HOME/hamlet-backups}"
KEEP_LOCAL="${KEEP_LOCAL:-120}"
LOG="$DEST/pull.log"
mkdir -p "$DEST"
log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*" >> "$LOG"; }

# One run at a time (logon and the daily trigger can overlap).
exec 9>"$DEST/.lock"
flock -n 9 || { log "another pull is running; skipping"; exit 0; }

before=$(ls "$DEST"/world-*.db 2>/dev/null | wc -l)
if ! out=$(rsync -a --timeout=60 --include='world-*.db' --exclude='*' \
  -e 'ssh -o BatchMode=yes -o ConnectTimeout=20 -o ServerAliveInterval=15' \
  "$REMOTE:auto_ai/deploy/backups/" "$DEST/" 2>&1); then
  log "FAILED: ${out//$'\n'/ | }"
  exit 1
fi
after=$(ls "$DEST"/world-*.db 2>/dev/null | wc -l)

# Keep the newest KEEP_LOCAL copies (they're small: tens of KB each).
ls -1t "$DEST"/world-*.db 2>/dev/null | tail -n +$((KEEP_LOCAL + 1)) | xargs -r rm -f

newest=$(ls -1t "$DEST"/world-*.db 2>/dev/null | head -1)
if [ -z "$newest" ]; then
  log "WARNING: no backups found on the server"
  exit 1
fi
age_h=$(( ($(date +%s) - $(stat -c %Y "$newest")) / 3600 ))
msg="ok: $((after - before)) new, newest $(basename "$newest") ($(stat -c %s "$newest") bytes, ${age_h}h old)"
# The server backs up nightly; an old newest copy means its backups have stopped.
[ "$age_h" -gt 50 ] && msg="WARNING: server backups look stale. $msg"
log "$msg"
echo "$msg"
