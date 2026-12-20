#!/usr/bin/env bash
# Runs the Postgres tests for supabase/migrations/ in a throwaway container.
set -u

DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$DIR/../.." && pwd)"
MIGRATIONS="$ROOT/supabase/migrations"

cleanup() { docker rm -f pgtest >/dev/null 2>&1; }
trap cleanup EXIT

docker run --rm -d --name pgtest -e POSTGRES_PASSWORD=test postgres:16 >/dev/null

# Wait for the server to accept connections.
for _ in $(seq 1 30); do
    if docker exec pgtest pg_isready -U postgres >/dev/null 2>&1; then
        break
    fi
    sleep 1
done
if ! docker exec pgtest pg_isready -U postgres >/dev/null 2>&1; then
    echo "FAIL: postgres never became ready"
    exit 1
fi

# Stub first, then every migration in order, then the tests.
{
    cat "$DIR/00_auth_stub.sql"
    for f in "$MIGRATIONS"/*.sql; do
        echo "-- ===== $f ====="
        cat "$f"
    done
    cat "$DIR/10_update_tests.sql"
    cat "$DIR/20_catalog_tests.sql"
    cat "$DIR/30_votes_reports_tests.sql"
    cat "$DIR/40_user_grants_tests.sql"
    cat "$DIR/50_reports_tests.sql"
    cat "$DIR/60_moderation_bypass_tests.sql"
    cat "$DIR/70_versioning_tests.sql"
    cat "$DIR/80_roles_audit_tests.sql"
    cat "$DIR/90_metrics_tests.sql"
    cat "$DIR/95_privacy_tests.sql"
    cat "$DIR/97_user_cards_tests.sql"
    cat "$DIR/98_tag_groups_tests.sql"
} | docker exec -i pgtest psql -U postgres -v ON_ERROR_STOP=1
status=$?

if [ "$status" -eq 0 ]; then
    echo "PASS"
    exit 0
else
    echo "FAIL"
    exit 1
fi
