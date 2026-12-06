#!/bin/sh
# Nightly logical backup of the CRM database, run by the `backup` service in
# docker-compose.prod.yml. Dumps are gzip'd into the mysql_backups volume and
# kept for RETENTION_DAYS. Copy them off the server too (see deploy/README.md):
# a backup on the same disk as the database does not survive losing the server.
set -eu

RETENTION_DAYS="${RETENTION_DAYS:-14}"
BACKUP_HOUR="${BACKUP_HOUR:-2}"   # 02:00 server time

while true; do
  now_hour=$(date +%H)
  if [ "$now_hour" -eq "$BACKUP_HOUR" ]; then
    stamp=$(date +%Y%m%d-%H%M%S)
    file="/backups/${DB_NAME}-${stamp}.sql.gz"
    echo "[backup] dumping ${DB_NAME} -> ${file}"
    # --single-transaction: consistent snapshot without locking InnoDB tables.
    if mysqldump -h mysql -u root --single-transaction --routines --triggers --no-tablespaces "$DB_NAME" | gzip -9 > "${file}.tmp"; then
      mv "${file}.tmp" "$file"
      echo "[backup] ok ($(du -h "$file" | cut -f1))"
    else
      rm -f "${file}.tmp"
      echo "[backup] FAILED" >&2
    fi
    find /backups -name "*.sql.gz" -mtime +"$RETENTION_DAYS" -delete
    sleep 3600   # don't run twice in the same hour
  fi
  sleep 300
done
