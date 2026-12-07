#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SERVICE_NAME="${HOST_REPL_HUB_SERVICE:-host-repl-hub.service}"
BRANCH="${HOST_REPL_DEPLOY_BRANCH:-main}"

cd "$REPO_DIR"
if [ -n "$(git status --porcelain)" ]; then
  echo "ERROR: Working tree is dirty in $REPO_DIR; aborting deploy." >&2
  exit 1
fi

echo "[deploy-hub] Pulling latest $BRANCH..."
git pull --ff-only origin "$BRANCH"

echo "[deploy-hub] Installing dependencies, building, and running checks..."
npm ci
npm run typecheck
npm run build
npm test

echo "[deploy-hub] Checks passed. Restarting $SERVICE_NAME..."
sudo -n systemctl restart "$SERVICE_NAME"
sleep 2
systemctl is-active "$SERVICE_NAME"
echo "[deploy-hub] Done."
