#!/usr/bin/env bash
# Runs the demo in a GitHub Codespace (or any dev container): the built app on one port, with sample data.
# It runs in development mode, so the sign-in below works. Not for a real drive: see docs/deployment.md.
set -euo pipefail
cd "$(dirname "$0")/.."

PORT="${PORT:-3000}"
export PORT
if [ -n "${CODESPACE_NAME:-}" ]; then
  # The app is opened through GitHub's port forwarding. The server has to know that address: the links
  # it shows use it, and it is the only address the admin console may send changes from.
  export BASE_URL="https://${CODESPACE_NAME}-${PORT}.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-app.github.dev}"
  export TRUST_PROXY=1
fi

[ -f dist/server/index.js ] || npm run build
# The sample test with candidates, answers and violations; only when there is no data yet.
[ -f "${DATA_DIR:-data}/campus-testing.db" ] || npm run seed:demo

echo
echo "Admin console: ${BASE_URL:-http://localhost:${PORT}}/admin"
echo "Sign in with:  admin@example.com / admin12345"
if [ -n "${CODESPACE_NAME:-}" ]; then
  echo
  echo "Only you can open that address. To let other people open it:"
  echo "  1. Change the admin password first: account menu (top right) > Account > Change password."
  echo "  2. In the Ports tab, right-click port ${PORT} > Port Visibility > Public."
  echo "It stays public while this codespace is running and is private again after a restart."
fi
echo
exec npm start
