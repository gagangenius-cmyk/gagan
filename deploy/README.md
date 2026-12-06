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

The `backup` service writes a gzip'd dump nightly to the `mysql_backups` volume (14-day
retention). **Also copy them off the server** (e.g. `rclone` to S3/R2/B2 from a host cron)
and test a restore every quarter:

```sh
gunzip -c <dump>.sql.gz | docker compose ... exec -T mysql sh -c 'mysql -u root -p"$MYSQL_ROOT_PASSWORD" restore_test'
```

## 6. Health

`GET /api/health` returns 200 when the app and database are up (503 otherwise); the
image's Docker `HEALTHCHECK` and any uptime monitor should use it.
