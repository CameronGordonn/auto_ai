#!/usr/bin/env bash
# Runs on the server, piped over ssh by deploy.sh and rollback.sh (the server needs no copy of it).
# Tags the image that is running now (hamlet:latest) with the commit it was built from, so rollback.sh can go
# back to it. Then keeps $IMAGE_KEEP of those tags (default 3): the running image's, whatever its age (after a
# rollback it can be the oldest), and the newest others by build time. With --no-prune it only tags.
set -euo pipefail
KEEP="${IMAGE_KEEP:-3}"
commit="$(docker image inspect --format '{{range .Config.Env}}{{println .}}{{end}}' hamlet:latest 2>/dev/null | sed -n 's/^GIT_COMMIT=//p' || true)"
if [[ "$commit" =~ ^[0-9a-f]{7,40}$ ]]; then
  docker tag hamlet:latest "hamlet:$commit"
  echo "kept hamlet:$commit"
else
  echo "no running image with a known commit to keep (${commit:-none})"
fi
[ "${1:-}" = "--no-prune" ] && exit 0
# docker images lists the newest first. The running image's tag is never in the list to remove.
others="$KEEP"
if [[ "$commit" =~ ^[0-9a-f]{7,40}$ ]]; then others=$((KEEP - 1)); fi
docker images hamlet --format '{{.Tag}}' | { grep -E '^[0-9a-f]{7,40}$' || true; } | { grep -vxF "${commit:-none}" || true; } |
  tail -n +"$((others + 1))" | while read -r old; do
  if docker rmi "hamlet:$old" >/dev/null 2>&1; then echo "removed hamlet:$old"; fi
done
