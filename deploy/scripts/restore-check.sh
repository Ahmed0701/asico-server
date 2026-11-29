#!/usr/bin/env bash
# The monthly test restore, unattended: restores the latest database dump into a throwaway database, checks that the
# tables are there and hold rows, then drops it. The live database is never touched.
# cron (as deploy): 30 3 1 * * /opt/asico/asico-server/deploy/scripts/restore-check.sh >> /opt/asico/backups/restore-check.log 2>&1
# Exits non-zero, and posts to ERROR_ALERT_WEBHOOK_URL (if set), when the restore or a check fails.
# With BACKUP_GPG_RECIPIENT the dumps are encrypted and the private key is off the server: test those by hand (see
# docs/deployment.md, Restore).
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require_env_file
trap 'notify "test restore FAILED at line $LINENO, see /opt/asico/backups/restore-check.log"' ERR
fail() {
  notify "test restore FAILED: $*"
  die "$*"
}

dump="$BACKUP_DIR/latest-db.dump"
if [[ ! -f "$dump" ]]; then
  if [[ -n "$(env_value BACKUP_GPG_RECIPIENT)" ]]; then
    log "backups are encrypted (BACKUP_GPG_RECIPIENT): test the restore by hand"
    exit 0
  fi
  fail "no $dump: has backup.sh run?"
fi

pg_user="$(env_value POSTGRES_USER)"
target="asico_restore_check"
psql_target() { compose exec -T db psql -v ON_ERROR_STOP=1 -U "$pg_user" -d "$target" -tAc "$1"; }
cleanup() { compose exec -T db dropdb -U "$pg_user" --if-exists "$target" >/dev/null 2>&1 || true; }
trap cleanup EXIT

cleanup
log "restoring $(readlink -f "$dump" 2>/dev/null || echo "$dump") into ${target}"
compose exec -T db createdb -U "$pg_user" "$target"
compose exec -T db pg_restore -U "$pg_user" -d "$target" --no-owner --exit-on-error <"$dump"

users="$(psql_target 'SELECT count(*) FROM "User"')"
villas="$(psql_target 'SELECT count(*) FROM "Villa"')"
items="$(psql_target 'SELECT count(*) FROM "StoreItem"')"
migrations="$(psql_target 'SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL')"
log "restored: ${users} users, ${villas} villas, ${items} store items, ${migrations} migrations"
((users > 0)) || fail "the restored database has no users"
((migrations > 0)) || fail "the restored database has no applied migrations"
log "test restore OK"
