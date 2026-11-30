#!/usr/bin/env bash
set -euo pipefail

# Deploy a specific commit of cv-generator on the production EC2 instance.
# Usage (as root): bash deploy_on_server.sh <40-char-git-sha>
# Also accepts DEPLOY_SHA from the environment if no positional argument is given.

DEPLOY_SHA="${1:-${DEPLOY_SHA:-}}"

if [[ ! "$DEPLOY_SHA" =~ ^[0-9a-f]{40}$ ]]; then
  echo "Error: expected a 40-character lowercase git commit SHA (got: '${DEPLOY_SHA}')" >&2
  echo "Usage: bash deploy_on_server.sh <40-char-git-sha>" >&2
  exit 1
fi

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Error: this script must be run as root." >&2
  exit 1
fi

echo "Waiting for cloud-init to finish (if still running)..."
cloud-init status --wait || true

APP_DIR="/home/cvapp/app"
cd "$APP_DIR"

echo "Fetching new-feature-branch and resetting to ${DEPLOY_SHA}..."
sudo -H -u cvapp git fetch origin new-feature-branch
sudo -H -u cvapp git reset --hard "$DEPLOY_SHA"
echo "Deployed commit: $(sudo -H -u cvapp git rev-parse HEAD)"

echo "Installing Python dependencies..."
sudo -H -u cvapp /home/cvapp/app/venv/bin/pip install -q -r requirements.txt

echo "Ensuring Playwright Chromium browser is installed..."
sudo -H -u cvapp /home/cvapp/app/venv/bin/playwright install chromium

echo "Restarting cv-generator service..."
systemctl restart cv-generator

echo "Checking application health on http://127.0.0.1:8000/health ..."
deadline=$((SECONDS + 60))
healthy=false
while (( SECONDS < deadline )); do
  if curl -fsS --max-time 5 http://127.0.0.1:8000/health >/dev/null 2>&1; then
    healthy=true
    break
  fi
  sleep 2
done

if [[ "$healthy" != "true" ]]; then
  echo "Error: health check did not succeed within 60 seconds." >&2
  echo "=== systemctl status cv-generator ===" >&2
  systemctl status cv-generator --no-pager || true
  echo "=== journalctl -u cv-generator (last 50 lines) ===" >&2
  journalctl -u cv-generator -n 50 --no-pager || true
  exit 1
fi

echo "Health check succeeded."
