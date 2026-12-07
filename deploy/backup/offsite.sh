#!/bin/sh
# Hourly off-site copy of /backups with rclone (the `offsite` service).
# `copy`, never `sync`: files removed or damaged on this server are not
# removed from the off-site bucket. The remote is named "offsite" and is
# configured entirely by environment variables, e.g. for Cloudflare R2:
#   RCLONE_CONFIG_OFFSITE_TYPE=s3
#   RCLONE_CONFIG_OFFSITE_PROVIDER=Cloudflare
#   RCLONE_CONFIG_OFFSITE_ACCESS_KEY_ID=...
#   RCLONE_CONFIG_OFFSITE_SECRET_ACCESS_KEY=...
#   RCLONE_CONFIG_OFFSITE_ENDPOINT=https://<account>.r2.cloudflarestorage.com
#   OFFSITE_PATH=crm-backups/prod
# Optional: OFFSITE_HEARTBEAT_URL is pinged after each successful copy.

if [ -z "${RCLONE_CONFIG_OFFSITE_TYPE:-}" ]; then
  echo "offsite: RCLONE_CONFIG_OFFSITE_TYPE is not set - backups stay on this server only"
  exec sleep 2147483647
fi

while true; do
  if rclone copy /backups "offsite:${OFFSITE_PATH:-crm-backups}" \
      --exclude "*.tmp" --min-age 2m --no-traverse --log-level NOTICE; then
    echo "offsite: copied $(date -u +%FT%TZ)"
    [ -z "${OFFSITE_HEARTBEAT_URL:-}" ] || wget -q -T 15 -O /dev/null "$OFFSITE_HEARTBEAT_URL" || true
  else
    echo "offsite: copy FAILED $(date -u +%FT%TZ)" >&2
  fi
  sleep 3600
done
