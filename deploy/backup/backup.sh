#!/bin/bash
# Backups for the CRM, run by the `backup` service in docker-compose.prod.yml.
#
#   nightly (BACKUP_HOUR, server time = UTC)
#     - every database: single-tenant DB_NAME, or (TENANCY_MODE=multi) the
#       control plane plus every workspace database listed in it
#     - the private file store (uploads, generated documents), if mounted
#     each one gzip'd and encrypted (AES-256, key from BACKUP_PASSPHRASE_FILE)
#     into /backups/daily/<stamp>/ with a SHA-256 manifest; kept RETENTION_DAYS.
#   hourly
#     - closes the current MySQL binary log and copies every closed one,
#       encrypted, to /backups/binlog/ - with the nightly dump this restores
#       to any moment (point-in-time recovery, at most ~1 hour lost).
#   monthly (1st of the month, after the nightly run)
#     - restore drill: the newest control-plane (or single) dump and one
#       random workspace dump are decrypted into scratch databases, checked
#       and dropped.
# After each successful nightly run / drill it pings BACKUP_HEARTBEAT_URL /
# BACKUP_DRILL_HEARTBEAT_URL (Healthchecks.io, Better Stack...) so a missing
# backup raises an alert. Off-site copies: the `offsite` service (rclone).
#
#   backup.sh            run forever (the container's entrypoint)
#   backup.sh once       one nightly run now
#   backup.sh binlogs    one binary-log copy now
#   backup.sh drill      one restore drill now
set -eu
set -o pipefail

DB_HOST="${DB_HOST:-mysql}"
DB_USER="${DB_USER_BACKUP:-root}"            # password: MYSQL_PWD
BACKUP_DIR="${BACKUP_DIR:-/backups}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
BINLOG_RETENTION_DAYS="${BINLOG_RETENTION_DAYS:-8}"
BACKUP_HOUR="${BACKUP_HOUR:-2}"
CONTROL_DB_NAME="${CONTROL_DB_NAME:-saas_control}"
FILES_DIR="${FILES_DIR:-/private-storage}"   # optional read-only mount
BINLOG_DIR="${BINLOG_DIR:-/var/lib/mysql}"   # optional read-only mount of the MySQL data dir
PASSPHRASE_FILE="${BACKUP_PASSPHRASE_FILE:-/run/secrets/backup_passphrase}"

log() { echo "[backup $(date -u +%FT%TZ)] $*"; }
fail() { log "FAILED: $*" >&2; return 1; }

mysql_cmd() { mysql -h "$DB_HOST" -u "$DB_USER" --batch --skip-column-names "$@"; }

encrypt() {
  if [ -s "$PASSPHRASE_FILE" ]; then
    openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass "file:$PASSPHRASE_FILE"
  elif [ "${BACKUP_ALLOW_UNENCRYPTED:-false}" = "true" ]; then
    cat
  else
    fail "no passphrase at $PASSPHRASE_FILE (set BACKUP_ALLOW_UNENCRYPTED=true only for testing)"
  fi
}
decrypt() {
  if [ -s "$PASSPHRASE_FILE" ]; then
    openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass "file:$PASSPHRASE_FILE"
  else
    cat
  fi
}
ext() { if [ -s "$PASSPHRASE_FILE" ]; then echo ".enc"; else echo ""; fi; }

ping_url() {
  [ -n "${1:-}" ] || return 0
  if command -v curl >/dev/null 2>&1; then curl -fsS -m 15 -o /dev/null "$1" || log "heartbeat ping failed"
  elif command -v wget >/dev/null 2>&1; then wget -q -T 15 -O /dev/null "$1" || log "heartbeat ping failed"
  fi
}

databases() {
  if [ "${TENANCY_MODE:-single}" = "multi" ]; then
    echo "$CONTROL_DB_NAME"
    mysql_cmd -e "SELECT db_name FROM \`$CONTROL_DB_NAME\`.tenants WHERE status <> 'provisioning' ORDER BY id"
  else
    echo "${DB_NAME:?DB_NAME is required in single-tenant mode}"
  fi
}

# Binlog position in the dump (as a comment), for point-in-time recovery -
# only when binary logging is on. mysqldump 8.x: --source-data; MariaDB /
# older: --master-data.
position_flag() {
  [ "$(mysql_cmd -e 'SELECT @@log_bin' 2>/dev/null)" = "1" ] || return 0
  if mysqldump --help 2>/dev/null | grep -q -- '--source-data'; then echo "--source-data=2"; else echo "--master-data=2"; fi
}

dump_one() {
  db="$1"; out="$2"
  # Valid names only (the list comes from the control plane).
  case "$db" in *[!a-zA-Z0-9_]*|"") fail "refusing database name '$db'"; return 1 ;; esac
  # --single-transaction: consistent InnoDB snapshot without locks.
  # source/master data (commented): binlog position for point-in-time recovery.
  # shellcheck disable=SC2046
  mysqldump -h "$DB_HOST" -u "$DB_USER" --single-transaction --routines --triggers --events \
      --no-tablespaces --hex-blob $(position_flag) --databases "$db" \
    | gzip -6 | encrypt > "$out.tmp" || return 1
  [ -s "$out.tmp" ] || return 1
  mv "$out.tmp" "$out"
}

nightly() {
  stamp=$(date -u +%Y%m%d-%H%M%S)
  dir="$BACKUP_DIR/daily/$stamp"
  mkdir -p "$dir"
  status=0
  for db in $(databases); do
    file="$dir/$db.sql.gz$(ext)"
    if dump_one "$db" "$file"; then
      log "dumped $db ($(du -h "$file" | cut -f1))"
    else
      rm -f "$file.tmp"; status=1; log "FAILED to dump $db" >&2
    fi
  done
  if [ -d "$FILES_DIR" ]; then
    file="$dir/files.tar.gz$(ext)"
    if tar -C "$FILES_DIR" -cf - . | gzip -6 | encrypt > "$file.tmp" && mv "$file.tmp" "$file"; then
      log "archived files ($(du -h "$file" | cut -f1))"
    else
      rm -f "$file.tmp"; status=1; log "FAILED to archive files" >&2
    fi
  fi
  (cd "$dir" && sha256sum -- * > MANIFEST.sha256) || status=1
  find "$BACKUP_DIR/daily" -mindepth 1 -maxdepth 1 -type d -mtime +"$RETENTION_DAYS" -exec rm -rf {} +
  if [ "$status" -eq 0 ]; then
    touch "$dir/OK"
    log "nightly backup complete: $dir"
    ping_url "${BACKUP_HEARTBEAT_URL:-}"
  else
    log "nightly backup INCOMPLETE: $dir" >&2
    ping_url "${BACKUP_HEARTBEAT_URL:+${BACKUP_HEARTBEAT_URL%/}/fail}"
  fi
  return "$status"
}

binlogs() {
  [ -d "$BINLOG_DIR" ] || { log "no binlog dir mounted; skipping"; return 0; }
  mkdir -p "$BACKUP_DIR/binlog"
  # Close the current log so everything up to now is in a finished file.
  mysql_cmd -e "FLUSH BINARY LOGS" || { log "FLUSH BINARY LOGS failed" >&2; return 1; }
  current=$(mysql_cmd -e "SHOW BINARY LOG STATUS" 2>/dev/null | cut -f1 || true)
  [ -n "$current" ] || current=$(mysql_cmd -e "SHOW MASTER STATUS" | cut -f1)
  copied=0
  for path in "$BINLOG_DIR"/binlog.[0-9]*; do
    [ -f "$path" ] || continue
    name=$(basename "$path")
    [ "$name" = "$current" ] && continue
    target="$BACKUP_DIR/binlog/$name.gz$(ext)"
    [ -f "$target" ] && continue
    if gzip -c "$path" | encrypt > "$target.tmp"; then mv "$target.tmp" "$target"; copied=$((copied + 1)); else rm -f "$target.tmp"; return 1; fi
  done
  find "$BACKUP_DIR/binlog" -type f -mtime +"$BINLOG_RETENTION_DAYS" -delete
  log "binary logs: $copied new"
}

restore_check() {
  file="$1"; scratch="$2"
  mysql_cmd -e "DROP DATABASE IF EXISTS \`$scratch\`; CREATE DATABASE \`$scratch\`"
  # The dump names its own database (--databases); point it at the scratch one.
  if ! decrypt < "$file" | gunzip \
    | sed -E -e "s/^CREATE DATABASE .*/-- (create skipped)/" -e "s/^USE \`[^\`]+\`;/USE \`$scratch\`;/" \
    | mysql -h "$DB_HOST" -u "$DB_USER" "$scratch"; then
    mysql_cmd -e "DROP DATABASE IF EXISTS \`$scratch\`" || true
    fail "could not restore $file"; return 1
  fi
  tables=$(mysql_cmd -e "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = '$scratch'")
  mysql_cmd -e "DROP DATABASE \`$scratch\`"
  [ "$tables" -gt 0 ] || { fail "$file restored no tables"; return 1; }
  log "restore drill: $(basename "$file") -> $tables tables OK"
}

drill() {
  latest=$(find "$BACKUP_DIR/daily" -mindepth 1 -maxdepth 1 -type d -exec test -f '{}/OK' ';' -print | sort | tail -1)
  [ -n "$latest" ] || { fail "no complete backup to drill"; return 1; }
  (cd "$latest" && sha256sum -c --quiet MANIFEST.sha256) || { fail "checksum mismatch in $latest"; return 1; }
  status=0
  first=$(ls "$latest" | grep -E '\.sql\.gz' | grep -E "^($CONTROL_DB_NAME|${DB_NAME:-__none__})\." | head -1 || true)
  [ -n "$first" ] || first=$(ls "$latest" | grep -E '\.sql\.gz' | head -1)
  restore_check "$latest/$first" "restore_drill_a" || status=1
  other=$(ls "$latest" | grep -E '\.sql\.gz' | grep -v "^$first\$" | shuf -n 1 2>/dev/null || true)
  [ -z "$other" ] || restore_check "$latest/$other" "restore_drill_b" || status=1
  if [ -f "$latest/files.tar.gz$(ext)" ]; then
    decrypt < "$latest/files.tar.gz$(ext)" | gunzip | tar -tf - > /dev/null && log "restore drill: files archive readable" || status=1
  fi
  if [ "$status" -eq 0 ]; then ping_url "${BACKUP_DRILL_HEARTBEAT_URL:-}"; else log "restore drill FAILED" >&2; fi
  return "$status"
}

case "${1:-loop}" in
  once) nightly ;;
  binlogs) binlogs ;;
  drill) drill ;;
  loop)
    log "started (nightly at ${BACKUP_HOUR}:00 UTC, binary logs hourly)"
    last_nightly=""; last_hourly=""
    while true; do
      hour=$(date -u +%H); today=$(date -u +%F)
      if [ "$last_hourly" != "$today-$hour" ]; then
        binlogs || true
        last_hourly="$today-$hour"
      fi
      if [ "$((10#$hour))" -eq "$BACKUP_HOUR" ] && [ "$last_nightly" != "$today" ]; then
        nightly || true
        [ "$(date -u +%d)" = "01" ] && { drill || true; }
        last_nightly="$today"
      fi
      sleep 300
    done
    ;;
  *) echo "usage: backup.sh [once|binlogs|drill]" >&2; exit 2 ;;
esac
