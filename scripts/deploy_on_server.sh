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

exec 9>/run/cv-generator-deploy.lock
flock -w 600 9 || { echo "another deploy is running" >&2; exit 1; }

APP_DIR="/home/cvapp/app"
ARMED=0
PREV_SHA=""

poll_health() {
  local deadline=$((SECONDS + 60))
  while (( SECONDS < deadline )); do
    if curl -fsS --max-time 5 http://127.0.0.1:8000/health >/dev/null 2>&1; then
      return 0
    fi
    sleep 2
  done
  return 1
}

on_exit() {
  local rc=$?
  if (( rc == 0 )) || (( ARMED != 1 )); then
    exit "$rc"
  fi

  if [[ -z "$PREV_SHA" || "$PREV_SHA" == "$DEPLOY_SHA" ]]; then
    echo "Skipping rollback (previous commit matches target commit: ${PREV_SHA:-unknown})." >&2
    exit "$rc"
  fi

  trap - EXIT
  set +e

  echo "Deploy failed (exit ${rc}); rolling back to ${PREV_SHA}..." >&2
  cd "$APP_DIR" || true
  sudo -H -u cvapp git reset --hard "$PREV_SHA" || true
  echo "Rolled back commit: $(sudo -H -u cvapp git rev-parse HEAD || echo unknown)" >&2
  sudo -H -u cvapp /home/cvapp/app/venv/bin/pip install -q -r requirements.txt || true
  systemctl restart cv-generator || true

  echo "Checking application health after rollback on http://127.0.0.1:8000/health ..." >&2
  if poll_health; then
    echo "Rollback succeeded: cv-generator is healthy on ${PREV_SHA}." >&2
  else
    echo "Rollback failed: cv-generator did not become healthy on ${PREV_SHA} within 60 seconds." >&2
    echo "=== systemctl status cv-generator (after rollback) ===" >&2
    systemctl status cv-generator --no-pager || true
    echo "=== journalctl -u cv-generator (last 50 lines, after rollback) ===" >&2
    journalctl -u cv-generator -n 50 --no-pager || true
  fi

  exit "$rc"
}
trap on_exit EXIT

echo "Waiting for cloud-init to finish (up to 20 minutes if still running)..."
ci_rc=0
timeout 1200 cloud-init status --wait || ci_rc=$?
if (( ci_rc == 124 )); then
  echo "cloud-init is still running after 20 minutes; not deploying" >&2
  exit 1
elif (( ci_rc != 0 )); then
  echo "cloud-init exited with status ${ci_rc}; continuing deploy."
fi

cd "$APP_DIR"
PREV_SHA="$(sudo -H -u cvapp git rev-parse HEAD)"
echo "Current commit before deploy: ${PREV_SHA}"

echo "Fetching remote branches and verifying ${DEPLOY_SHA}..."
sudo -H -u cvapp git fetch --prune origin '+refs/heads/*:refs/remotes/origin/*'

if ! sudo -H -u cvapp git cat-file -e "${DEPLOY_SHA}^{commit}"; then
  echo "commit ${DEPLOY_SHA} not found after fetching origin" >&2
  exit 1
fi

ARMED=1
sudo -H -u cvapp git reset --hard "$DEPLOY_SHA"
echo "Deployed commit: $(sudo -H -u cvapp git rev-parse HEAD)"

echo "Installing Python dependencies..."
sudo -H -u cvapp /home/cvapp/app/venv/bin/pip install -q -r requirements.txt

echo "Ensuring Playwright Chromium browser is installed..."
sudo -H -u cvapp /home/cvapp/app/venv/bin/playwright install chromium

echo "Restarting cv-generator service..."
systemctl restart cv-generator

echo "Checking application health on http://127.0.0.1:8000/health ..."
if ! poll_health; then
  echo "Error: health check did not succeed within 60 seconds." >&2
  echo "=== systemctl status cv-generator ===" >&2
  systemctl status cv-generator --no-pager || true
  echo "=== journalctl -u cv-generator (last 50 lines) ===" >&2
  journalctl -u cv-generator -n 50 --no-pager || true
  exit 1
fi

ARMED=0
echo "Health check succeeded."
