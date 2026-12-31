#!/usr/bin/env bash
# Refuses to deploy an environment whose wrangler.jsonc still has a REPLACE_... placeholder (a resource that does not exist yet),
# and checks that staging and production share no resource id or queue/workflow name. Usage: check-release-config.sh staging|production
set -euo pipefail
cd "$(dirname "$0")/.."
env_name="${1:-}"
case "$env_name" in staging | production) ;; *) echo "usage: $0 staging|production" >&2; exit 2 ;; esac

# Split the file at the "env": { line (not counting comment lines). Above it is production, below it is staging.
split_line=$(grep -n '^  "env": {' wrangler.jsonc | head -1 | cut -d: -f1)
[ -n "$split_line" ] || { echo "wrangler.jsonc has no env block" >&2; exit 1; }
prod=$(head -n $((split_line - 1)) wrangler.jsonc | grep -v '^\s*//' || true)
stag=$(tail -n +"$split_line" wrangler.jsonc | grep -v '^\s*//' || true)

if [ "$env_name" = production ]; then body="$prod"; else body="$stag"; fi
if echo "$body" | grep -q 'REPLACE_'; then
  echo "RELEASE BLOCKED: $env_name still has a placeholder in wrangler.jsonc:" >&2
  echo "$body" | grep -n 'REPLACE_' >&2
  echo "Create the resource, put its real id in, and run this again." >&2
  exit 1
fi

# No resource may appear in both environments: an id or a queue or workflow name used twice means shared data.
shared=$(comm -12 \
  <(echo "$prod" | grep -oE '"(id|database_id|queue|name)": "[^"]+"' | grep -vE '"name": "(USER_STATE|COMPANY_BILLING|learn-mcp-step-21)"' | sort -u) \
  <(echo "$stag" | grep -oE '"(id|database_id|queue|name)": "[^"]+"' | grep -vE '"name": "(USER_STATE|COMPANY_BILLING|learn-mcp-step-21)"' | sort -u) || true)
# KNOWN GAPS the learner accepted on 2026-12-29 (plan.md, REVIEW.md): the free plan is full, so staging uses production's sign-in D1.
# Anything else shared is still a block, and staging must never be given production's enterprise Hyperdrive config.
G1='"database_id": "d51311c4-fb72-4bee-8151-869e76921496"'
if echo "$shared" | grep -qF "$G1"; then
  echo "KNOWN GAP G1: staging shares production's sign-in D1 (learn-mcp-step-13-auth). Accepted in plan.md; listed in NOTES.md." >&2
  shared=$(echo "$shared" | grep -vF "$G1" || true)
fi
if [ "$env_name" = staging ] && echo "$stag" | grep -q '"binding": "HYPERDRIVE_ENTERPRISE"'; then
  echo "KNOWN GAP G2 is that staging has NO HYPERDRIVE_ENTERPRISE binding; it now has one. Bind it only to a staging-only config." >&2
  echo "$stag" | grep -A2 'HYPERDRIVE_ENTERPRISE' >&2
  exit 1
fi
if [ -n "$shared" ]; then
  echo "RELEASE BLOCKED: staging and production share a resource (nothing may be shared between environments):" >&2
  echo "$shared" >&2
  exit 1
fi
echo "Release config OK for $env_name (no placeholder left; no sharing except the known gaps above)."
