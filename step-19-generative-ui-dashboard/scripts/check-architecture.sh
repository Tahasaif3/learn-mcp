#!/usr/bin/env bash
# Checks the boundaries in ARCHITECTURE.md. Prints each violation and exits 1 if there is any.
# It reads text only (grep), so it cannot see a boundary crossed through a re-export or a string built at run time.
set -u
cd "$(dirname "$0")/.."

fail=0
TOOLS="src/tools.ts src/company-tools.ts src/draft-tools.ts src/playbook-tools.ts src/search-tools.ts src/dashboard-tools.ts"

# Lines of code (not comment lines) that match a pattern, in the files given. Prints "file:line:text".
code_hits() {
  local pattern="$1"; shift
  grep -nE -- "$pattern" "$@" 2>/dev/null | grep -vE '^[^:]+:[0-9]+:[[:space:]]*(//|/\*|\*)' || true
}

# Report every hit of a pattern as a violation of a rule.
violation() {
  local rule="$1" why="$2" hits="$3"
  if [ -n "$hits" ]; then
    echo "ARCHITECTURE VIOLATION $rule: $why"
    echo "$hits" | sed 's/^/    /'
    fail=1
  fi
}

ALL_SRC=$(ls src/*.ts)
except() { # files in $ALL_SRC without the ones named
  local out="$ALL_SRC" f
  for f in "$@"; do out=$(echo "$out" | grep -v "^src/$f$"); done
  echo "$out"
}

# A1: the pg driver, transactions and the tenant setting live in db.ts.
violation A1 "only src/db.ts may import the pg driver or open a connection (use import type elsewhere)" \
  "$(code_hits '^import +(pg|\* as pg|\{)[^;]* from "pg"|require\("pg"\)|new (pg\.)?(Client|Pool)\(' $(except db.ts))"
violation A1 "only src/db.ts (and src/seed.ts) may open a transaction or call set_config" \
  "$(code_hits "set_config|['\"\`]begin['\"\`]" $(except db.ts seed.ts))"

# A2: keys and object names come from the tenant helpers.
violation A2 "idFromName may appear only in src/user-state-client.ts" \
  "$(code_hits 'idFromName\(' $(except user-state-client.ts))"
violation A2 "idFromName must be given tenantObjectName(...)" \
  "$(code_hits 'idFromName\(' src/user-state-client.ts | grep -v 'tenantObjectName(' || true)"
violation A2 "KV (KVNamespace, SETTINGS) may be used only in src/index.ts and src/company-tools.ts" \
  "$(code_hits 'KVNamespace|\bSETTINGS\b' $(except index.ts company-tools.ts))"
violation A2 "a KV call must use a key built by tenantKey(...)" \
  "$(code_hits '\bkv\.(get|put|delete|list)\(' src/company-tools.ts | grep -vE 'kv\.(get|put|delete)\((key|tenantKey\()' || true)"
if ! grep -qE 'const key = tenantKey\(' src/company-tools.ts; then
  violation A2 "the KV key in company-tools.ts must be made by tenantKey(...)" "src/company-tools.ts: no 'const key = tenantKey(' found"
fi

# A3: secrets are read in the entry point and the two database files only.
violation A3 "secrets may be read only in src/index.ts, src/db.ts and src/router.ts" \
  "$(code_hits 'BETTER_AUTH_SECRET|REQUEST_STATE_SECRET|DATABASE_URL|ENTERPRISE_DATABASE_URL|\.connectionString' $(except index.ts db.ts router.ts seed.ts))"

# A4: who imports whom.
violation A4 "nothing may import src/index.ts" \
  "$(code_hits '(from|import)[[:space:]]+"\./index(\.ts)?"|import\("\./index' $ALL_SRC)"
violation A4 "src/ must not import from test/, scripts/ or widgets/ (only the built widgets-dist)" \
  "$(code_hits '(from|import)[[:space:]]+"\.\./(test|scripts|widgets)/|import\("\.\./(test|scripts|widgets)/' $ALL_SRC)"
violation A4 "widgets must not import from src/" \
  "$(grep -rnE '(from|import)[[:space:]]+"(\.\./)+src(/|")|import\("(\.\./)+src/' widgets/src 2>/dev/null || true)"
violation A4 "tool modules must not import confirm, scopes or audit (the guards are applied only in index.ts)" \
  "$(code_hits '(from|import)[[:space:]]+"\./(confirm|scopes|audit)(\.ts)?"|import\("\./(confirm|scopes|audit)' $TOOLS)"

# A5: no company or person as a tool input.
violation A5 "a tool input schema must not have an org or user id field (they come from the token)" \
  "$(code_hits '\b(org_?[iI]d|user_?[iI]d)\??[[:space:]]*:[[:space:]]*z\.' $TOOLS)"

if [ "$fail" -ne 0 ]; then
  echo
  echo "Architecture check FAILED. The rules are in ARCHITECTURE.md; change a rule on its own, never together with the code it governs."
  exit 1
fi
echo "Architecture check passed (A1 to A5)."
