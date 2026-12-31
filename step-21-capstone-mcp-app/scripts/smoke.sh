#!/usr/bin/env bash
# A smoke test that needs no sign-in and no secret: is this URL the right server, up and asking for a token?
# Usage: scripts/smoke.sh https://learn-mcp-step-21-staging.taha-mcp.workers.dev
# It proves the Worker is up, that /mcp refuses an unsigned call (401) and points to its own metadata, and that the metadata
# names this same host as the resource. It does NOT prove a tool works: the oracle and browser check (VERIFICATION.md) do that.
set -euo pipefail
base="${1:?usage: smoke.sh <https://host>}"
base="${base%/}"
host="${base#https://}"

headers=$(curl -s -i --max-time 30 -X POST "$base/mcp" -H "content-type: application/json" -H "accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}')
code=$(echo "$headers" | head -1 | awk '{print $2}')
[ "$code" = "401" ] || { echo "SMOKE FAILED: POST /mcp without a token gave $code, expected 401" >&2; exit 1; }
echo "$headers" | grep -i '^www-authenticate:' | grep -q "resource_metadata=\"$base/" \
  || { echo "SMOKE FAILED: the 401 does not point to this host's own metadata ($base)" >&2; exit 1; }

meta=$(curl -s --max-time 30 "$base/.well-known/oauth-protected-resource/mcp")
echo "$meta" | grep -q "\"resource\":\"$base/mcp\"" \
  || { echo "SMOKE FAILED: the metadata does not name $base/mcp as its resource" >&2; exit 1; }
echo "Smoke test passed for $host: /mcp answers 401 with its own metadata."
