#!/usr/bin/env bash
# Writes a fresh set of secrets to the file given as $1 (default: .env), mode 600.
# Used for local runs and to create the Kubernetes Secret on the server. Never commit the output.
set -euo pipefail
out="${1:-.env}"
if [[ -e "$out" ]]; then
  echo "$out already exists; refusing to overwrite it" >&2
  exit 1
fi
rand() { openssl rand -hex "$1"; }
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
openssl ecparam -name prime256v1 -genkey -noout 2>/dev/null | openssl pkcs8 -topk8 -nocrypt -out "$tmp/admin.key"
openssl ec -in "$tmp/admin.key" -pubout -out "$tmp/admin.pub" 2>/dev/null
openssl genpkey -algorithm ed25519 -out "$tmp/ledger.key"
umask 077
cat >"$out" <<ENV
# Generated $(date -u +%Y-%m-%dT%H:%M:%SZ). Keep this file private.
POSTGRES_PASSWORD=$(rand 24)
TICKETS_DB_PASSWORD=$(rand 24)
PAYMENTS_DB_PASSWORD=$(rand 24)
LEDGER_OWNER_PASSWORD=$(rand 24)
LEDGER_APP_PASSWORD=$(rand 24)
PUBLIC_API_KEY=pk_$(rand 16)
TICKET_INTERNAL_SECRET=$(rand 32)
LEDGER_INTERNAL_SECRET=$(rand 32)
IDEMPOTENCY_HMAC_KEY=$(rand 32)
ADMIN_JWT_PRIVATE_KEY=$(base64 -w0 "$tmp/admin.key")
ADMIN_JWT_PUBLIC_KEY=$(base64 -w0 "$tmp/admin.pub")
LEDGER_SIGNING_KEY=$(base64 -w0 "$tmp/ledger.key")
ADMIN_EMAIL=${ADMIN_EMAIL:-admin@eticketing.local}
ADMIN_PASSWORD=${ADMIN_PASSWORD:-$(rand 12)}
ENV
chmod 600 "$out"
echo "wrote $out"
