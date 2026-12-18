#!/usr/bin/env bash
# Waits until the compose stack from containers/compose.e2e.yaml can serve the
# e2e tests: Keycloak has imported the realm, the frontend serves the app and
# its /api proxy reaches a healthy backend (which ran its migrations).
set -euo pipefail

keycloak_url="http://localhost:${E2E_KEYCLOAK_PORT:-8080}"
frontend_url="http://localhost:${E2E_FRONTEND_PORT:-5174}"
timeout="${E2E_WAIT_TIMEOUT:-300}"

wait_for() {
  local name="$1" url="$2"
  local deadline=$((SECONDS + timeout))
  until curl --silent --fail --output /dev/null --max-time 5 "$url"; do
    if ((SECONDS >= deadline)); then
      echo "$name not ready after ${timeout}s: $url" >&2
      return 1
    fi
    sleep 2
  done
  echo "$name ready: $url"
}

wait_for "Keycloak realm" "$keycloak_url/realms/invulhulpen/.well-known/openid-configuration"
wait_for "Frontend" "$frontend_url/"
wait_for "Backend via frontend proxy" "$frontend_url/api/health"
