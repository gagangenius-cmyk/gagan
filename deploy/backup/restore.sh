#!/bin/bash
# Restores one database from the backups made by backup.sh - into a NEW
# database by default, so the live one is never overwritten by mistake.
#
#   restore.sh <daily/.../db.sql.gz.enc> <target_db> [--until "YYYY-MM-DD HH:MM:SS"] [--replace]
#
#   --until    point-in-time recovery: after loading the nightly dump, replay
#              the binary logs (from /backups/binlog) up to this moment (UTC),
#              for this database only. Pick a time just before the mistake.
#   --replace  allow a target database that already has tables (it is dropped).
#
# Run inside the backup container (it has the tools, the passphrase and the
# backups):
#   docker compose -f docker-compose.prod.yml exec backup \
#     /restore.sh /backups/daily/20270102-020000/tenant_acme.sql.gz.enc tenant_acme_restored --until "2027-01-02 14:35:00"
# Then check the restored copy, and switch over (rename, or point the
# control plane's tenants.db_name at it) only once it is right.
set -eu
set -o pipefail

DB_HOST="${DB_HOST:-mysql}"
DB_USER="${DB_USER_BACKUP:-root}"
BACKUP_DIR="${BACKUP_DIR:-/backups}"
PASSPHRASE_FILE="${BACKUP_PASSPHRASE_FILE:-/run/secrets/backup_passphrase}"

dump="${1:?usage: restore.sh <dump> <target_db> [--until DATETIME] [--replace]}"
target="${2:?target database name required}"
shift 2
until=""; replace=false
while [ $# -gt 0 ]; do
  case "$1" in
    --until) until="${2:?--until needs a value}"; shift 2 ;;
    --replace) replace=true; shift ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done
case "$target" in *[!a-zA-Z0-9_]*) echo "invalid target name" >&2; exit 2 ;; esac
[ -f "$dump" ] || { echo "no such file: $dump" >&2; exit 2; }

decrypt() {
  case "$1" in
    *.enc) openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass "file:$PASSPHRASE_FILE" < "$1" ;;
    *) cat "$1" ;;
  esac
}
q() { mysql -h "$DB_HOST" -u "$DB_USER" --batch --skip-column-names -e "$1"; }

existing=$(q "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = '$target'")
if [ "$existing" -gt 0 ]; then
  [ "$replace" = true ] || { echo "$target already has $existing tables - pass --replace to drop it first" >&2; exit 1; }
  q "DROP DATABASE \`$target\`"
fi
q "CREATE DATABASE IF NOT EXISTS \`$target\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"

# The database the dump came from, and the binlog position it was taken at.
header=$(decrypt "$dump" | gunzip | head -c 200000 || true)
source_db=$(printf '%s' "$header" | sed -n -E 's/^USE `([^`]+)`;.*/\1/p' | head -1)
echo "restoring $(basename "$dump") (database $source_db) into $target ..."
decrypt "$dump" | gunzip \
  | sed -E -e "s/^CREATE DATABASE .*/-- (create skipped)/" -e "s/^USE \`[^\`]+\`;/USE \`$target\`;/" \
  | mysql -h "$DB_HOST" -u "$DB_USER" "$target"
echo "dump loaded: $(q "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = '$target'") tables"

[ -n "$until" ] || exit 0

position=$(printf '%s' "$header" | grep -m1 -E "(MASTER|SOURCE)_LOG_FILE" || true)
[ -n "$position" ] || { echo "the dump has no binlog position (binary logging was off) - cannot replay" >&2; exit 1; }
start_file=$(printf '%s' "$position" | sed -E "s/.*_LOG_FILE='([^']+)'.*/\1/")
start_pos=$(printf '%s' "$position" | sed -E "s/.*_LOG_POS=([0-9]+).*/\1/")
echo "replaying binary logs from $start_file:$start_pos until $until (UTC) ..."

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
files=()
for enc in $(ls "$BACKUP_DIR/binlog" | sort); do
  name="${enc%.gz.enc}"; name="${name%.gz}"
  [[ "$name" < "$start_file" ]] && continue
  decrypt "$BACKUP_DIR/binlog/$enc" | gunzip > "$work/$name"
  files+=("$work/$name")
done
[ "${#files[@]}" -gt 0 ] || { echo "no binary logs from $start_file on in $BACKUP_DIR/binlog" >&2; exit 1; }
# --start-position applies to the first file only; --rewrite-db sends the
# source database's changes to the restored copy (--database filters after
# the rewrite, so it names the target).
mysqlbinlog --start-position="$start_pos" --stop-datetime="$until" \
    --rewrite-db="$source_db->$target" --database="$target" "${files[@]}" \
  | mysql -h "$DB_HOST" -u "$DB_USER"
echo "done: $target is at $until"
