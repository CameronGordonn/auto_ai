# The server's SSH address (user@address) for deploy.sh and rollback.sh, kept out of the repo (#329): set DEPLOY_HOST
# in the environment, or put a line DEPLOY_HOST=user@address in .env. Only that one line of .env is ever read.
# Sourced from the repo's top folder.
if [ -z "${DEPLOY_HOST:-}" ] && [ -f .env ]; then
  DEPLOY_HOST="$(sed -n 's/^DEPLOY_HOST=//p' .env | tail -1 | tr -d "\r\"' ")"
fi
if [ -z "${DEPLOY_HOST:-}" ]; then
  echo "The server's address isn't set: add a line DEPLOY_HOST=user@address to .env (it stays out of the repo)." >&2
  exit 1
fi
HOST="$DEPLOY_HOST"
