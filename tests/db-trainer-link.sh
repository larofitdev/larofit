#!/usr/bin/env bash
# Checks the trainer access rules in a throwaway database on this computer (needs PostgreSQL).
# Never touches Supabase. From the project folder:  bash tests/db-trainer-link.sh
set -euo pipefail
cd "$(dirname "$0")/.."
BIN=$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | tail -1); BIN=${BIN:-$(dirname "$(command -v initdb)")}
D=$(mktemp -d); AS=""; if [ "$(id -u)" = 0 ]; then chown postgres "$D"; AS="setpriv --reuid=postgres --regid=postgres --clear-groups"; fi
trap '$AS "$BIN/pg_ctl" -D "$D/db" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$D"' EXIT
$AS "$BIN/initdb" -D "$D/db" -U postgres -A trust >/dev/null
$AS "$BIN/pg_ctl" -D "$D/db" -o "-k $D -c listen_addresses=" -l "$D/log" -w start >/dev/null
Q="psql -h $D -U postgres -v ON_ERROR_STOP=1 -q"
$Q <<'S'
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth; create extension "uuid-ossp";
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth, public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
S
$Q -f supabase/schema.sql
$Q -f supabase/migrations/20261231000000_trainer_link.sql
OUT=$($Q -f tests/db-trainer-link.sql 2>&1) || { echo "$OUT"; exit 1; }
echo "$OUT" | grep -oE '(ok  |FAIL) .*|ERROR.*' 
! echo "$OUT" | grep -qE 'FAIL|ERROR'
echo "all $(echo "$OUT" | grep -c 'ok  ') checks pass"
