#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -ne 1 ]; then
  echo "Usage: bash scripts/smoke-bundle.sh dist/nano-symphony-<VERSION>.tar.gz" >&2
  exit 64
fi

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
case "$1" in
  /*) ARCHIVE="$1" ;;
  *) ARCHIVE="${REPO_ROOT}/$1" ;;
esac
BUN_BIN="$(command -v bun)"
TMP_DIR="$(mktemp -d /tmp/nano-symphony-release-smoke.XXXXXX)"
SERVER_PID=""

cleanup() {
  set +e
  if [ -n "${SERVER_PID}" ] && kill -0 "${SERVER_PID}" 2>/dev/null; then
    kill -TERM "${SERVER_PID}" 2>/dev/null
    for _ in {1..20}; do
      if ! kill -0 "${SERVER_PID}" 2>/dev/null; then break; fi
      sleep 0.1
    done
    if kill -0 "${SERVER_PID}" 2>/dev/null; then kill -KILL "${SERVER_PID}" 2>/dev/null; fi
  fi
  if [ -n "${SERVER_PID}" ]; then wait "${SERVER_PID}" 2>/dev/null; fi
  rm -rf "${TMP_DIR}"
}
trap cleanup EXIT

test -s "${ARCHIVE}"
tar -xzf "${ARCHIVE}" -C "${TMP_DIR}"
PORT="$("${BUN_BIN}" -e 'const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() }); console.log(server.port); server.stop(true)')"
TOKEN="fake-bundle-smoke-token"
BASE="http://127.0.0.1:${PORT}"

cd "${TMP_DIR}"
env -i \
  PATH="${PATH}" \
  HOME="${TMP_DIR}" \
  API_TOKEN="${TOKEN}" \
  PORT="${PORT}" \
  HOST="127.0.0.1" \
  DB_PATH="${TMP_DIR}/smoke.db" \
  WORKFLOW_PATH="${TMP_DIR}/share/templates/WORKFLOW.example.md" \
  WORKSPACE_ROOT="${TMP_DIR}/workspaces" \
  SYMPHONY_DATA="${TMP_DIR}/data" \
  SYMPHONY_SHARE_ROOT="${TMP_DIR}/share" \
  NO_BROWSER="1" \
  RUN_LOG_ENABLED="false" \
  LOG_LEVEL="info" \
  "${BUN_BIN}" index.js > server.log 2>&1 &
SERVER_PID=$!

ready="0"
for _ in {1..80}; do
  if ! kill -0 "${SERVER_PID}" 2>/dev/null; then break; fi
  code="$(curl -s -o /dev/null -w '%{http_code}' "${BASE}/api/v1/health" || true)"
  if [ "${code}" = "200" ]; then ready="1"; break; fi
  sleep 0.1
done
if [ "${ready}" != "1" ]; then
  echo "Extracted bundle did not become healthy within eight seconds" >&2
  while IFS= read -r line; do printf 'server=%s\n' "${line}" >&2; done < server.log
  exit 1
fi

anon_html="$(curl -s -o anon.html -w '%{http_code}' "${BASE}/")"
anon_api="$(curl -s -o anon-api.json -w '%{http_code}' "${BASE}/api/v1/issues")"
html="$(<anon.html)"
if [[ "${html}" == *"${TOKEN}"* || "${html}" == *"__SYMPHONY_API_TOKEN__"* ]]; then
  echo "Anonymous HTML exposed token material" >&2
  exit 1
fi

bad_login="$(curl -s -o bad-login.json -w '%{http_code}' -H 'Content-Type: application/json' -d '{"token":"wrong-fake-token"}' "${BASE}/api/v1/auth/login")"
good_login="$(curl -s -D login.headers -c cookies.txt -o login.json -w '%{http_code}' -H 'Content-Type: application/json' -d "{\"token\":\"${TOKEN}\"}" "${BASE}/api/v1/auth/login")"
login_headers="$(<login.headers)"
if [[ "${login_headers}" != *"HttpOnly"* || "${login_headers}" != *"SameSite=Strict"* ]]; then
  echo "Login cookie lacks required attributes" >&2
  exit 1
fi

session_api="$(curl -s -b cookies.txt -o session-api.json -w '%{http_code}' "${BASE}/api/v1/issues")"
bearer_api="$(curl -s -H "Authorization: Bearer ${TOKEN}" -o bearer-api.json -w '%{http_code}' "${BASE}/api/v1/issues")"
query_api="$(curl -s -o query-api.json -w '%{http_code}' "${BASE}/api/v1/issues?token=${TOKEN}")"
set +e
sse_api="$(curl -s --max-time 1 -b cookies.txt -o sse.txt -w '%{http_code}' "${BASE}/api/v1/events/stream")"
sse_exit=$?
set -e
if [ "${sse_exit}" != "0" ] && [ "${sse_exit}" != "28" ]; then exit "${sse_exit}"; fi
logout="$(curl -s -b cookies.txt -c cookies.txt -o logout.json -w '%{http_code}' -X POST "${BASE}/api/v1/auth/logout")"
after_logout="$(curl -s -b cookies.txt -o after-logout.json -w '%{http_code}' "${BASE}/api/v1/issues")"

printf 'anonymous_html=%s anonymous_api=%s bad_login=%s good_login=%s session_api=%s bearer_api=%s query_api=%s sse=%s logout=%s after_logout=%s\n' \
  "${anon_html}" "${anon_api}" "${bad_login}" "${good_login}" "${session_api}" "${bearer_api}" "${query_api}" "${sse_api}" "${logout}" "${after_logout}"

test "${anon_html}" = "200"
test "${anon_api}" = "401"
test "${bad_login}" = "401"
test "${good_login}" = "200"
test "${session_api}" = "200"
test "${bearer_api}" = "200"
test "${query_api}" = "401"
test "${sse_api}" = "200"
test "${logout}" = "200"
test "${after_logout}" = "401"
