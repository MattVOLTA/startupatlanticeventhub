#!/usr/bin/env bash
set -euo pipefail
: "${PACK:?Provide the approved issue 7 pack}" "${REFERENCE:?Provide the approved issue 11 pack}"
[[ "$(node -v)" == "v$(cat .nvmrc)" ]] || { echo 'Use Node from .nvmrc' >&2; exit 1; }
check() { (cd "$1"; echo "$2  SHA256SUMS" | shasum -a 256 -c -; shasum -a 256 -c SHA256SUMS); }
check "$REFERENCE" 4c1973f2888bf9afe524ee5b891b06737ad97c559f929b8528bcb1a84dd2d5ae
check "$PACK" 2c2c5ae989d7bab718b95d1b4a8b4a1320fa8a4e54e3db7a9ec5a9407476df6f
export npm_config_offline=true VITE_SUPABASE_URL=http://127.0.0.1:65401 VITE_SUPABASE_ANON_KEY=local-only VITE_EVENT_DISCOVERY=current
unset SUPABASE_SERVICE_ROLE_KEY EVENTBRITE_TOKEN OPENAI_API_KEY GEMINI_API_KEY CRON_SECRET VITE_EVENTBRITE_TOKEN
source tests/checked.sh
checked 8 npm test
checked 13 npm run test:discovery
checked 5 node --test tests/terms.test.mjs
checked 5 node --test tests/outcome.test.mjs
bash tests/database.sh
tsc --noEmit -p tsconfig.app.json
tsc --noEmit -p tsconfig.node.json
deno check --no-lock --deny-import supabase/functions/sync-events/index.ts
eslint .
npm run build
git diff --check
