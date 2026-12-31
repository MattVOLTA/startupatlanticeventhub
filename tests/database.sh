#!/usr/bin/env bash
set -euo pipefail
: "${PACK:?Set PACK}" "${REFERENCE:?Set REFERENCE}"
source tests/checked.sh
unset PHASE PGHOSTADDR PGSERVICE PGUSER PGPORT PGOPTIONS PGPASSWORD PGPASSFILE
PGHOST="$(mktemp -d /tmp/hub.XXXXXXXX)"
export PGHOST PGDATABASE=checks NO_COLOR=1
cleanup() {
  if [[ -n ${service:-} ]]; then kill "$service" || true; fi
  if [[ -n ${visitor:-} ]]; then kill "$visitor" || true; fi
  if [[ -f "$PGHOST/db/postmaster.pid" ]]; then pg_ctl -D "$PGHOST/db" -m immediate stop; fi
  if [[ $PGHOST == /tmp/hub.???????? ]]; then rm -rf "$PGHOST"; fi
}
trap cleanup EXIT
initdb -D "$PGHOST/db" -E UTF8 --no-locale -A trust >"$PGHOST/init.log"
pg_ctl -D "$PGHOST/db" -o "-k $PGHOST -h ''" -l "$PGHOST/pg.log" start
createdb "$PGDATABASE"
sql() { psql -X -q -v ON_ERROR_STOP=1 "$@"; }
sql -f tests/schema.sql -f supabase/migrations/*event_discovery.sql
sql -f tests/access.sql -f tests/transactions.sql
port() { node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'; }
rest() {
  PGRST_DB_URI="postgres:///$PGDATABASE?host=$PGHOST" PGRST_DB_ANON_ROLE=$1 PGRST_SERVER_HOST=127.0.0.1 PGRST_SERVER_PORT=$2 postgrest >"$PGHOST/$1.log" 2>&1 &
  pid=$!
  for _ in {1..60}; do
    if curl --silent --fail --noproxy '*' "http://127.0.0.1:$2/" >/dev/null && kill -0 "$pid"; then return; fi
    sleep .1
  done
  cat "$PGHOST/$1.log"; exit 1
}
start() {
  local s v
  s=$(port); rest service_role "$s"; service=$pid
  v=$(port); rest anon "$v"; visitor=$pid
  export TEST_REST="http://127.0.0.1:$s" PUBLIC_REST="http://127.0.0.1:$v"
}
handler() {
  checked 1 deno test --no-lock --cached-only --allow-env --allow-read="$PACK,$REFERENCE" --allow-net="${TEST_REST#http://},${PUBLIC_REST#http://}" "$@"
}
stop() {
  kill "$service" "$visitor"
  wait "$service" || true
  wait "$visitor" || true
  unset service visitor
}
cycle() {
  PHASE=$1 handler tests/release.test.ts
  PHASE=$1 checked 1 node --test tests/through.test.mjs
}
sql -f tests/upgrade.sql
sql -f supabase/migrations/*event_admission.sql -f supabase/migrations/*refresh.sql
sql -f tests/upgraded.sql -f tests/trial_seed.sql
sql -f supabase/migrations/*refined_trial.sql -f tests/refined_trial.sql
sql -f tests/access.sql -f tests/transactions.sql -f tests/admission.sql
start
checked 1 node --test tests/service.test.mjs
handler tests/handler.test.ts
sql -c "truncate table events,discovery_history,discovery_scores cascade; select discovery_switch('trial','local')"
handler tests/refresh.test.ts
checked 1 node --test tests/through.test.mjs
stop
# A and B share the safe daily writer. A activates with the visitor release.
# B adds independent revision/monitoring support and the stamped schedule.
for first in A B; do
  export PGDATABASE="order$first"
  createdb "$PGDATABASE"
  sql -f tests/schema.sql -f supabase/migrations/*event_discovery.sql -f supabase/migrations/*event_admission.sql
  if [[ $first == B ]]; then
    sql -f supabase/migrations/*refresh.sql
    start
    PHASE=free handler tests/release.test.ts
    sql -c "set role anon; select id,url from events where is_shareable"
    stop
  fi
  start
  cycle free
  sql -c "update event_admission set verified_slot=verified_slot-1"
  cycle incomplete
  cycle mixed
  if [[ $first == A ]]; then
    cycle free
    cycle failure
    cycle removed
    stop
    sql -f supabase/migrations/*refresh.sql
    start
  fi
  cycle free
  sql -c "update event_admission set verified_slot=verified_slot-1"
  cycle incomplete
  cycle mixed
  # Retain revision mapping while withdrawing B reporting.
  sql -c "revoke execute on function refresh_backlog() from service_role"
  cycle mixed
  stop
done
