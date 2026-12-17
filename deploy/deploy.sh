#!/usr/bin/env bash
# Deploy the current commit to the server: back up the world, upload the code, keep the running image, rebuild,
# restart, check. If the new version misbehaves, deploy/rollback.sh goes back to the kept image.
# Run from your own computer, in the repo:  ./deploy/deploy.sh
# Uses DEPLOY_HOST (from .env, see deploy/host.sh). Uploads committed code only (git archive), never .env.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
source deploy/host.sh # HOST, from DEPLOY_HOST or its line in .env
SITE="${DEPLOY_SITE:-https://murmel.vps.webdock.cloud}"
COMMIT="$(git rev-parse --short=12 HEAD)"

if ! git diff --quiet HEAD -- . ':!data' 2>/dev/null; then
  echo "Note: you have uncommitted changes; only the committed version ($COMMIT) is deployed."
fi

echo "== backup"
ssh -o BatchMode=yes "$HOST" 'cd ~/auto_ai/deploy && ./backup.sh 2>&1 | tail -1'

echo "== upload $COMMIT"
git archive --format=tar HEAD | ssh -o BatchMode=yes "$HOST" 'cd ~/auto_ai && tar -x -C .'

echo "== keep the running image (for deploy/rollback.sh)"
ssh -o BatchMode=yes "$HOST" 'bash -s' <deploy/keep-image.sh

echo "== build and restart"
ssh -o BatchMode=yes "$HOST" "cd ~/auto_ai/deploy && GIT_COMMIT=$COMMIT docker compose build -q 2>&1 | tail -2 && docker compose up -d 2>&1 | tail -1"

echo "== trim the build cache"
# Every build adds to Docker's build cache and nothing else clears it: by 16 Dec 2026 it held 5.9 GB of the server's
# 15 GB disk. Keep the newest 1 GB (enough for a quick next build); a failure here never fails the deploy.
ssh -o BatchMode=yes "$HOST" 'docker builder prune -f --max-used-space 1gb 2>&1 | tail -1' || echo "(could not trim the build cache; the deploy is fine)"

echo "== check"
for i in $(seq 1 30); do
  v="$(curl -fsS "$SITE/api/review?days=1" 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin)["version"])' 2>/dev/null || true)"
  if [ "$v" = "$COMMIT" ]; then echo "live: $COMMIT"; exit 0; fi
  sleep 3
done
echo "The site did not report version $COMMIT within 90 s (it says: ${v:-nothing}). Check: ssh $HOST 'cd ~/auto_ai/deploy && docker compose logs --tail 50 hamlet'" >&2
exit 1
