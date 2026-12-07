# Production deployment (VPS + Docker + Cloudflare)

```
Internet ─► Cloudflare (DDoS, WAF, TLS, edge rate limits)
              │  only Cloudflare IPs may reach the server
              ▼
         nginx :443  (per-IP limits, size limits, timeouts)
              │
      ┌───────┴────────┐
   app ×2           worker ×1   (scheduled jobs run only here)
      └───────┬────────┘
     internal network (no internet, no published ports)
      ┌───────┴────────┐
    MySQL 8.4       Redis 7     + nightly backup container
```

## 1. Server

- Ubuntu 24.04 LTS, Docker Engine + Compose plugin, unattended security updates on.
- Firewall: allow SSH only from your IPs; allow 80/443 **only from Cloudflare ranges**:
  ```sh
  ufw default deny incoming
  ufw allow from <your-office-ip> to any port 22
  for ip in $(curl -s https://www.cloudflare.com/ips-v4) $(curl -s https://www.cloudflare.com/ips-v6); do
    ufw allow proto tcp from "$ip" to any port 80,443
  done
  ufw enable
  ```
  Docker can bypass ufw for published ports; publish only nginx (already the case)
  or use Cloudflare Tunnel (`cloudflared`) and publish nothing at all.

## 2. Cloudflare

- DNS record proxied (orange cloud). SSL/TLS mode **Full (strict)**.
- Create an **Origin Certificate**, save as `deploy/nginx/certs/origin.pem` and `origin.key` (never commit them).
- Security: WAF managed rules on, Bot Fight Mode on, "Always Use HTTPS" on.
- Rate limiting rules (edge, before traffic reaches the server):
  - `/api/auth/*`, `/api/client-portal-auth/*` - 20 requests / 1 min per IP → block 10 min
  - `/api/web-to-leads`, `/api/pop-to-leads`, `/api/live-chat-leads` - 60 / 1 min per IP → managed challenge
- Put the real domain into `deploy/nginx/nginx.conf` (`server_name`).
- Refresh `deploy/nginx/cloudflare-realip.conf` occasionally from https://www.cloudflare.com/ips.

## 3. Configuration

`cp .env.example .env.production` and fill in every value. In addition, the compose
file needs: `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_ROOT_PASSWORD`, `REDIS_PASSWORD`
(long random strings: `openssl rand -hex 32`). `DATABASE_URL`/`REDIS_URL` are built by
compose from these. Keep `.env.production` mode `600`, owned by root.

## 4. First start / data migration

```sh
docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build mysql redis
# import the current production database into the new MySQL, then:
docker compose -f docker-compose.prod.yml --env-file .env.production exec -T mysql \
  sh -c 'mysql -u root -p"$MYSQL_ROOT_PASSWORD" "$MYSQL_DATABASE"' < migrations/<file>.sql   # each pending migration, in order
docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build
```

Running the app on the same host/network as MySQL is the single biggest latency
win: today every query crosses the internet to a remote database.

## 5. Backups

What the `backup` service does (deploy/backup/backup.sh):

| When | What | Kept |
| --- | --- | --- |
| nightly, 02:00 UTC | every database - single-tenant `DB_NAME`, or the control plane plus every workspace database - and the file store, gzip'd and AES-256 encrypted, with a SHA-256 manifest, in `/backups/daily/<stamp>/` | `BACKUP_RETENTION_DAYS` (14) |
| hourly | closed MySQL binary logs, encrypted, in `/backups/binlog/` (point-in-time recovery, at most ~1 h lost) | 8 days |
| 1st of the month | restore drill: checksums verified, the control-plane dump and one random workspace dump restored into scratch databases and dropped, the file archive read | - |

The `offsite` service copies `/backups` to object storage every hour (copy only, never delete).

**Set up (once):**

1. Passphrase - without it nothing is backed up, and without a copy of it nothing can be restored:
   ```sh
   mkdir -p deploy/secrets && openssl rand -base64 48 > deploy/secrets/backup_passphrase && chmod 600 deploy/secrets/backup_passphrase
   ```
   Store a copy in your password manager, **not** on this server.
2. Off-site: create a bucket (Cloudflare R2, Backblaze B2, S3) with object lock or versioning, and a key
   that can write but not delete. Put `RCLONE_CONFIG_OFFSITE_*` and `OFFSITE_PATH` in `.env.production`
   (example in deploy/backup/offsite.sh). Use a bucket lifecycle rule for retention (e.g. 90 days).
3. Monitoring: create three checks in Healthchecks.io / Better Stack and set `BACKUP_HEARTBEAT_URL`
   (daily), `BACKUP_DRILL_HEARTBEAT_URL` (monthly) and `OFFSITE_HEARTBEAT_URL` (hourly). A missing ping
   means a missing backup.

**Run by hand:** `docker compose -f docker-compose.prod.yml exec backup /backup.sh once` (or `binlogs`, `drill`).

**Restore** (always into a new database first, check it, then switch):

```sh
# whole database as of last night
docker compose -f docker-compose.prod.yml exec backup /restore.sh /backups/daily/<stamp>/tenant_acme.sql.gz.enc tenant_acme_restored
# to a moment (UTC), e.g. just before a bad bulk delete
docker compose -f docker-compose.prod.yml exec backup /restore.sh /backups/daily/<stamp>/tenant_acme.sql.gz.enc tenant_acme_restored --until "2027-01-02 14:35:00"
```
Then either rename the databases, or (multi-tenant) point the workspace at the copy:
`UPDATE saas_control.tenants SET db_name = 'tenant_acme_restored' WHERE slug = 'acme'` (the app picks it
up within a minute). Files:
`openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass file:/run/secrets/backup_passphrase < files.tar.gz.enc | tar -xzf - -C <dir>`.
Restoring a copy from off-site: `rclone copy offsite:<path>/daily/<stamp> /backups/daily/<stamp>` first.

**Quarterly:** besides the automatic drill, restore one workspace by hand to a moment with `--until`
and log in to it - and record the time it took (your real recovery time).

## 6. Health and monitoring

- **Uptime:** point an external monitor (Better Stack, UptimeRobot, Healthchecks.io...)
  at `https://<any app host>/api/health` every minute. It returns 200 when the app, the
  database (and, multi-tenant, the control plane) and Redis are reachable, 503 otherwise.
  Alert on two consecutive failures. The image's Docker `HEALTHCHECK` uses it too.
- **Details:** `/api/health?verbose=true` with header `x-health-token: $HEALTHCHECK_TOKEN`
  adds latencies, the error text and `APP_VERSION`. Without the token the details are
  hidden in production.
- **Errors:** set `SENTRY_DSN`. Every unhandled server error (and the routes that report
  their own) is sent with the route, the workspace, `SENTRY_ENVIRONMENT` and `APP_VERSION`;
  emails and long numbers (phones, passport / Emirates ID numbers) are masked first.
  Set an alert in Sentry for new issues and for a spike in events.
- **Backups:** see section 5 - the backup container pings `BACKUP_HEARTBEAT_URL` after
  each successful run; have the monitor alert when the ping is missing.
- **Security log:** each workspace's admins see sign-ins, failures, permission changes
  and exports under Configuration > Security Log.

## 7. Personal data and offboarding

- **A person asks for their data, or for erasure (GDPR, UAE PDPL):** in the workspace,
  Configuration > Privacy Requests. Search by email or phone, then **Export their data**
  (a JSON file of every record about them) or **Erase** (CEO only). Erasure removes
  everything that identifies the person - names, contacts, ID and passport numbers,
  notes, uploaded documents, the client-portal login - but keeps payment and contract
  rows (de-identified) for the legal retention period. Each request is kept in the
  register on that page and in the security log. Nightly backups still hold the old
  data until they rotate out (`BACKUP_RETENTION_DAYS`); say so in the privacy policy.
- **A customer leaves (multi-tenant):**
  1. If they want their data: `docker compose -f docker-compose.prod.yml exec backup
     /export-tenant.sh <database> <workspace id>` (both from `npm run tenancy -- tenant:list`).
     It writes an **unencrypted** `tar.gz` (SQL dump plus files) to `/backups/exports/`.
     Send it over a secure channel, then delete it.
  2. Platform console > Manage > **Cancel workspace** (or `tenant:cancel --slug ... --reason ...`).
     Nobody can use it from then on. It can be restored for `OFFBOARDING_RETENTION_DAYS`
     (30) days. Restored workspaces come back suspended.
  3. After that the worker's nightly job (03:00 UTC) drops the database, deletes the
     files and hosts, and anonymises the workspace row. Payments and the control audit
     log are kept. `tenant:purge-due` runs the same step by hand.
- **Data residency:** each server keeps its customers' data in one region (database,
  files, backups). For customers who need EU, UAE or India residency, run a separate
  stack in that region with its own control plane and off-site bucket in the same
  region, and record it in `tenants.region`.
