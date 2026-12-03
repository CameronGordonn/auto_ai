#!/usr/bin/env bash
# Go back to an image that deploy.sh kept, restart on it, and check the version as deploy.sh does.
# Run from your own computer, in the repo:  ./deploy/rollback.sh [commit] [--restore-db <backup>]
#   commit        a kept image (deploy.sh keeps the last 3); without one, the newest kept image that isn't running.
#   --restore-db  also puts back a backup from deploy/backups/ on the server, e.g. the one deploy.sh took
#                 (its name is in deploy.sh's "== backup" line). Asks first, and backs up the world as it is now.
# Only the keeper runs this (CLAUDE.md, rule 4). Uses DEPLOY_HOST and DEPLOY_SITE like deploy.sh.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
HOST="${DEPLOY_HOST:-hamlet@193.180.215.52}"
SITE="${DEPLOY_SITE:-https://murmel.vps.webdock.cloud}"

usage() {
  echo "usage: deploy/rollback.sh [commit] [--restore-db world-YYYY-MM-DD_HH-MM-SS.db]" >&2
  exit 2
}
WANT=""
BACKUP=""
while [ $# -gt 0 ]; do
  case "$1" in
    --restore-db)
      [ $# -ge 2 ] || usage
      BACKUP="$(basename "$2")"
      shift 2
      ;;
    -*) usage ;;
    *)
      [ -z "$WANT" ] || usage
      WANT="$1"
      shift
      ;;
  esac
done
[ -z "$WANT" ] || [[ "$WANT" =~ ^[0-9a-f]{4,40}$ ]] || {
  echo "not a commit: $WANT" >&2
  exit 2
}
[ -z "$BACKUP" ] || [[ "$BACKUP" =~ ^world-[0-9_-]+\.db$ ]] || {
  echo "not a backup's name (world-YYYY-MM-DD_HH-MM-SS.db): $BACKUP" >&2
  exit 2
}

on_server() { ssh -o BatchMode=yes "$HOST" "cd ~/auto_ai/deploy && $1"; }

echo "== kept images"
RUNNING="$(on_server "docker image inspect --format '{{range .Config.Env}}{{println .}}{{end}}' hamlet:latest | sed -n 's/^GIT_COMMIT=//p'")"
KEPT="$(on_server "docker images hamlet --format '{{.Tag}}'" | grep -E '^[0-9a-f]{7,40}$' || true)"
echo "running: ${RUNNING:-unknown}"
echo "kept:    $(echo "$KEPT" | tr '\n' ' ')"
if [ -n "$WANT" ]; then
  TARGET="$(echo "$KEPT" | grep -E "^${WANT:0:12}" | head -1 || true)"
else
  TARGET="$(echo "$KEPT" | grep -vxF "${RUNNING:-none}" | head -1 || true)"
fi
if [ -z "$TARGET" ]; then
  echo "No kept image ${WANT:+for $WANT }to go back to." >&2
  exit 1
fi
if [ "$TARGET" = "$RUNNING" ] && [ -z "$BACKUP" ]; then
  echo "$TARGET is already running."
  exit 0
fi

if [ -n "$BACKUP" ]; then
  on_server "test -f backups/$BACKUP" || {
    echo "No backup deploy/backups/$BACKUP on the server. Its backups:" >&2
    on_server "ls -1 backups | tail -5" >&2
    exit 1
  }
  echo
  echo "This puts back the island's world as it was in $BACKUP."
  echo "Everything it did, made, earned, posted and remembered since then is lost from the island."
  echo "(A backup of the world as it is now is taken first, so this can be undone the same way.)"
  read -r -p "Type restore to go on: " answer || answer=""
  [ "$answer" = "restore" ] || {
    echo "Stopped; nothing changed."
    exit 1
  }
  echo "== backup of now"
  # Restore only over a world that was just backed up. If the server can't back up (say the container is down),
  # stop here: restore by hand with deploy/README.md section 8.
  if ! out="$(on_server './backup.sh 2>&1')" || ! grep -q '^\[backup\] wrote ' <<<"$out"; then
    echo "$out" | tail -5 >&2
    echo "The backup of the world as it is now failed, so nothing was changed." >&2
    exit 1
  fi
  echo "$out" | tail -1
fi

echo "== roll back to $TARGET"
ssh -o BatchMode=yes "$HOST" 'bash -s -- --no-prune' <deploy/keep-image.sh
on_server "docker tag hamlet:$TARGET hamlet:latest"
if [ -n "$BACKUP" ]; then
  echo "== restore $BACKUP"
  # Once it is stopped, the world's own files also go to backups/pre-restore-<time>/ (-wal and -shm when present).
  # Then the restore steps in deploy/README.md section 8.
  PRE="backups/pre-restore-$(date -u +%Y-%m-%d_%H-%M-%S)"
  on_server "docker compose stop hamlet && mkdir -p $PRE && docker compose cp hamlet:/app/data/world.db $PRE/world.db && { docker compose cp hamlet:/app/data/world.db-wal $PRE/ 2>/dev/null || true; } && { docker compose cp hamlet:/app/data/world.db-shm $PRE/ 2>/dev/null || true; } && docker compose cp backups/$BACKUP hamlet:/app/data/world.db && docker compose run --rm --no-deps --user root --entrypoint sh hamlet -c 'chown node:node /app/data/world.db && rm -f /app/data/world.db-wal /app/data/world.db-shm'" || {
    echo "The restore failed partway, and the hamlet container may be stopped. The world from before it is in deploy/$PRE on the server; see deploy/README.md section 8." >&2
    exit 1
  }
  echo "the world before the restore: deploy/$PRE"
fi
on_server "docker compose up -d --no-build hamlet 2>&1 | tail -1"

echo "== check"
for _ in $(seq 1 30); do
  v="$(curl -fsS "$SITE/api/review?days=1" 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin)["version"])' 2>/dev/null || true)"
  if [ "$v" = "$TARGET" ]; then
    echo "live: $TARGET"
    exit 0
  fi
  sleep 3
done
echo "The site did not report version $TARGET within 90 s (it says: ${v:-nothing}). Check: ssh $HOST 'cd ~/auto_ai/deploy && docker compose logs --tail 50 hamlet'" >&2
exit 1
