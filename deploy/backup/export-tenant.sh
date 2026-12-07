#!/bin/bash
# Exports one workspace for handover - the customer asked for their data, or
# before cancelling it. Writes /backups/exports/<db>-<stamp>.tar.gz with:
#   database.sql   full dump of the workspace database (MySQL / MariaDB)
#   files/         its uploaded files and generated documents
# NOT encrypted: send it to the customer over a secure channel (an expiring
# link, an encrypted archive with the password sent separately) and delete it
# here afterwards.
#
#   docker compose -f docker-compose.prod.yml exec backup /export-tenant.sh tenant_acme 4
#     (database name and workspace id: npm run tenancy -- tenant:list)
set -eu
set -o pipefail

DB_HOST="${DB_HOST:-mysql}"
DB_USER="${DB_USER_BACKUP:-root}"            # password: MYSQL_PWD
BACKUP_DIR="${BACKUP_DIR:-/backups}"
FILES_DIR="${FILES_DIR:-/private-storage}"

db="${1:?usage: export-tenant.sh <database> [tenant id]}"
tenant_id="${2:-}"
case "$db" in *[!a-zA-Z0-9_]*) echo "invalid database name" >&2; exit 2 ;; esac
case "$tenant_id" in *[!0-9]*) echo "invalid tenant id" >&2; exit 2 ;; esac

stamp=$(date -u +%Y%m%d-%H%M%S)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$BACKUP_DIR/exports" "$work/export/files"
chmod 700 "$BACKUP_DIR/exports"

mysqldump -h "$DB_HOST" -u "$DB_USER" --single-transaction --routines --triggers --no-tablespaces --hex-blob "$db" > "$work/export/database.sql"
# Files: <storage>/files/tenant-<id> in the app's layout (PRIVATE_STORAGE_DIR).
if [ -n "$tenant_id" ]; then
  for dir in "$FILES_DIR/files/tenant-$tenant_id" "$FILES_DIR/tenant-$tenant_id"; do
    [ -d "$dir" ] && cp -a "$dir/." "$work/export/files/" && break
  done
fi
cat > "$work/export/README.txt" <<TXT
Export of workspace database $db, made $(date -u +%FT%TZ).
database.sql - MySQL dump (import with: mysql <new database> < database.sql)
files/       - uploaded files and generated documents
TXT
out="$BACKUP_DIR/exports/$db-$stamp.tar.gz"
tar -C "$work/export" -czf "$out" .
chmod 600 "$out"
echo "export written: $out ($(du -h "$out" | cut -f1))"
