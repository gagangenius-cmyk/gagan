# Go-live guide: from this repository to a running CRM SaaS

Step by step, in order. Each step says **who** can do it and **how to check**
it worked. Technical background is in `deploy/README.md`; this guide is the
checklist.

Throughout, `yourcrm.com` stands for your own domain. Replace it everywhere.

| Host | What it serves |
| --- | --- |
| `crm.dmconsultants.example` (any name) | DM's own CRM (the existing data) |
| `<company>.yourcrm.com` | each customer's workspace |
| `app.yourcrm.com` | the public signup page |
| `ops.yourcrm.com` | your platform console (only you) |

Shortcut used below (run it on the server, in the project folder):

```sh
alias dc='docker compose -f docker-compose.prod.yml --env-file .env.production'
```

---

## Part A - Do these first (security, before anything else)

### A1. Change every secret that was in git
The old database password, `JWT_SECRET` and `CRON_SECRET` were committed in
the past. They were removed, but **they are still in the GitHub history**, so
treat them as public.

1. Change the MySQL password of the CRM user on the current database server.
2. Create new values (one per secret):
   ```sh
   node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"
   ```
   for `JWT_SECRET`, `DOCUMENT_SIGNING_SECRET`, `CRON_SECRET`, `HEALTHCHECK_TOKEN`.
3. Put the new values wherever the app runs today. Everyone is signed out
   once (new `JWT_SECRET`); that is expected.
4. Also regenerate the Meta app secret, the Pusher secret and the Vercel Blob
   token if they were ever shared or committed.

**Check:** the old password no longer signs in to MySQL.

### A2. Close the database to the internet
The current database server accepts connections from anywhere. In its
firewall allow port 3306 only from the server(s) running the app (and your
office IP if you need it). After the move (Part C) the database is never
reachable from outside at all.

### A3. Make the GitHub repository private
If it is public, switch it to private (GitHub > Settings > General > Danger
Zone). The history still contains the old secrets.

---

## Part B - Prepare (accounts and server)

### B1. Buy what you need
- A VPS: Ubuntu 24.04, at least 4 vCPU / 8 GB RAM / 80 GB SSD to start
  (Hetzner, DigitalOcean, Contabo, AWS Lightsail...). Pick the region closest
  to your customers (e.g. UAE/Europe).
- A domain (`yourcrm.com`) with its DNS on **Cloudflare** (free plan is fine).
- A bucket for off-site backups: Cloudflare R2 or Backblaze B2.
- Optional but recommended: Sentry (errors), Better Stack or UptimeRobot
  (uptime), an email sending service (Resend).

### B2. Set up the server
On the VPS, as root:

```sh
apt update && apt -y upgrade
apt -y install unattended-upgrades git ufw
curl -fsSL https://get.docker.com | sh           # Docker Engine + compose plugin
```

Firewall: SSH only from your IP, web only from Cloudflare (copy the block in
`deploy/README.md` section 1).

### B3. Get the code onto the server
```sh
git clone https://github.com/gagangenius-cmyk/gagan.git /opt/crm
cd /opt/crm
```
(For a private repository use a GitHub deploy key or a fine-grained token with
read access only.)

**Check:** `docker --version` works and `ls /opt/crm/docker-compose.prod.yml` exists.

---

## Part C - Cloudflare

### C1. DNS records (all **proxied**, orange cloud) pointing to the VPS IP
- `yourcrm.com`
- `*.yourcrm.com` (wildcard: every customer workspace, `app.` and `ops.`)
- DM's own host, if it is on another domain

### C2. TLS
- SSL/TLS mode: **Full (strict)**; "Always Use HTTPS" on.
- SSL/TLS > Origin Server > **Create certificate** for `yourcrm.com` and
  `*.yourcrm.com` (and DM's host). Save on the server as
  `deploy/nginx/certs/origin.pem` and `deploy/nginx/certs/origin.key`
  (`chmod 600`, never commit them).
- In `deploy/nginx/nginx.conf` replace `crm.example.com` with your domain in
  both `server_name` lines (keep the `*.` form), and add DM's host if separate.

### C3. Protection
- Security: WAF managed rules on, Bot Fight Mode on.
- Rate limiting rules: copy the two rules in `deploy/README.md` section 2.
- Zero Trust > Access: put `ops.yourcrm.com` behind Cloudflare Access (only your
  email can open it). The console also has its own password + authenticator.
- Turnstile: add a widget for `app.yourcrm.com`; you get a **site key** and a
  **secret key** (for step D1).

---

## Part D - Configure

### D1. Create `.env.production`
```sh
cp .env.example .env.production && chmod 600 .env.production
```
Fill in. The important values:

| Variable | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `TENANCY_MODE` / `NEXT_PUBLIC_TENANCY_MODE` | `multi` (both) |
| `DB_NAME` | `crm_gagan` (DM's database keeps its name) |
| `DB_USER`, `DB_PASSWORD`, `DB_ROOT_PASSWORD`, `REDIS_PASSWORD` | new random values: `openssl rand -hex 32` |
| `CONTROL_DATABASE_URL` | `mysql://root:<DB_ROOT_PASSWORD>@mysql:3306/saas_control` |
| `TENANT_ADMIN_DATABASE_URL` | `mysql://root:<DB_ROOT_PASSWORD>@mysql:3306/` |
| `TENANT_DB_PREFIX` | `tenant_` |
| `TENANT_ROOT_DOMAIN` | `yourcrm.com` |
| `SIGNUP_ENABLED` / `SIGNUP_HOSTS` | `true` / `app.yourcrm.com` |
| `PLATFORM_ADMIN_HOSTS` | `ops.yourcrm.com` |
| `SIGNUP_TURNSTILE_SITE_KEY` / `SIGNUP_TURNSTILE_SECRET` | from step C3 |
| `JWT_SECRET`, `DOCUMENT_SIGNING_SECRET`, `CRON_SECRET`, `HEALTHCHECK_TOKEN` | the new values from A1 |
| `PUSHER_*`, `NEXT_PUBLIC_PUSHER_*` | your Pusher app (realtime chat and notifications) |
| `RESEND_API_KEY`, `PLATFORM_FROM_EMAIL`, `PLATFORM_NOTIFY_EMAIL` | email sending |
| `SENTRY_DSN`, `SENTRY_ENVIRONMENT=production` | error tracking |
| `BACKUP_*`, `OFFSITE_*`, `RCLONE_CONFIG_OFFSITE_*` | step D2 |

Leave `DATABASE_URL`, `REDIS_URL`, `FILE_STORAGE_DRIVER` and `PRIVATE_STORAGE_DIR`
alone - compose sets them. Leave `META_*` empty: each company enters its own
Meta details in its settings.

Only want DM on the new server, no SaaS yet? Use `TENANCY_MODE=single`, skip
the signup/platform values, and skip steps E3-E5 and Part F.

### D2. Backups (do not skip)
```sh
mkdir -p deploy/secrets
openssl rand -base64 48 > deploy/secrets/backup_passphrase
chmod 600 deploy/secrets/backup_passphrase
cat deploy/secrets/backup_passphrase     # copy into your password manager NOW
```
Without a copy of this passphrase **no backup can ever be restored**.
Then create the off-site bucket and key (write, not delete) and the three
heartbeat checks - `deploy/README.md` section 5.

---

## Part E - First start

### E1. Start the database and copy DM's data across
```sh
dc up -d mysql redis
```
From a machine that can reach the **old** database, make a dump (it asks for
the password; type it, never put it on the command line):
```sh
mysqldump -h <old-db-host> -u <old-user> -p --single-transaction --routines --triggers \
  --set-gtid-purged=OFF crm_gagan > crm_gagan.sql
```
Copy `crm_gagan.sql` to the server (`scp`), then:
```sh
dc exec -T mysql sh -c 'mysql -u root -p"$MYSQL_ROOT_PASSWORD" crm_gagan' < crm_gagan.sql
rm crm_gagan.sql                        # it contains personal data
```
The dump already includes `schema_migrations` (all migrations up to
20261213 were applied on 2026-12-07), so nothing has to be re-run by hand.

### E2. Give the app's database user its rights
The app user may only touch the CRM databases:
```sh
dc exec mysql sh -c 'mysql -u root -p"$MYSQL_ROOT_PASSWORD"' <<'SQL'
GRANT ALL PRIVILEGES ON `crm_gagan`.*   TO '<DB_USER>'@'%';
GRANT ALL PRIVILEGES ON `tenant\_%`.*   TO '<DB_USER>'@'%';
GRANT ALL PRIVILEGES ON `saas_control`.* TO '<DB_USER>'@'%';
SQL
```
(Replace `<DB_USER>` with the value from `.env.production`.)

### E3. Create the control plane and register DM as the first workspace
```sh
dc --profile tools build ops
dc --profile tools run --rm ops npm run tenancy -- control:migrate
dc --profile tools run --rm ops npm run tenancy -- tenant:adopt \
   --slug dm --name "DM Consultants" --db crm_gagan --host crm.dmconsultants.example --legacy-dm
```
`--legacy-dm` keeps DM's own agreement and letter templates.

### E4. Create your platform admin account
```sh
read -s PLATFORM_ADMIN_PASSWORD && export PLATFORM_ADMIN_PASSWORD   # 14+ chars, upper, lower, digit
dc --profile tools run --rm -e PLATFORM_ADMIN_PASSWORD ops \
   npm run tenancy -- platform:admin-create --username ops --name "Your Name" --email you@yourcrm.com
unset PLATFORM_ADMIN_PASSWORD
```

### E5. Start everything
```sh
dc up -d --build
dc ps                                   # all "running" / "healthy"
```

**Check:**
- `https://crm.dmconsultants.example/api/health` returns `{"status":"ok"...}`.
- DM staff can sign in and see their leads.
- `https://ops.yourcrm.com/platform` - sign in, scan the QR code with an
  authenticator app (Google Authenticator, 1Password...).

---

## Part F - Set up the business side (platform console)

### F1. Prices and payment instructions
In the console set the plan prices (Starter / Pro / Enterprise, per-seat
price) and your bank transfer details. Customers see these on the signup page.

### F2. Test the whole customer journey yourself
1. Open `https://app.yourcrm.com/signup`, register a test company.
2. You receive a payment reference (`PAY-...`). On the status page, report a
   fake transaction number.
3. In the console, **confirm** the payment. The workspace
   `<slug>.yourcrm.com` is created within seconds.
4. Sign in there as the new admin; change the temporary password.
5. Cancel the test workspace in the console (Manage > Cancel workspace).

**Check:** each step works and the test company never sees DM's data.

### F3. Legal pages (needs a lawyer)
Before the first real customer: terms of service, privacy policy and a data
processing agreement (DPA). They must mention backups keep deleted data up to
`BACKUP_RETENTION_DAYS` days and that you are a processor for your customers'
client data (GDPR / UAE PDPL).

---

## Part G - Move DM over (cut-over day)

1. Tell DM staff a time (evening/weekend); about 30-60 minutes.
2. Stop the old app (so no new data is written).
3. Redo step E1 with a fresh dump (drop and re-create `crm_gagan` first:
   `DROP DATABASE crm_gagan; CREATE DATABASE crm_gagan;`). The workspace
   registration from E3 stays.
4. Point DM's domain at Cloudflare/the VPS.
5. **Meta Lead Ads:** in DM's workspace, Configuration > Company Settings >
   Integrations, enter Meta's page token, app secret and verify token; in
   Meta for Developers change the webhook URL to
   `https://<DM host>/api/webhooks/meta`. Send a test lead from Meta's Lead
   Ads Testing Tool and check it appears.
6. **Website forms** (web-to-lead, popup, live chat): in the same settings page
   create an intake API key and the allowed website origin; update the forms
   on the website to send the `x-api-key` header.
7. Keep the old server and database untouched (read-only) for two weeks, then
   delete them.

**Check:** a new lead from the website and from Meta arrives; a payment receipt
prints; staff can upload and open a document.

---

## Part H - Monitoring (same day as go-live)

1. Uptime monitor on `https://<DM host>/api/health` every minute, alert after
   2 failures.
2. Sentry: alert on new issues.
3. Backups: the next morning, check the three heartbeat checks are green and
   that `dc exec backup ls /backups/daily` shows last night's folder.
4. Run a restore drill once by hand now (`deploy/README.md` section 5) and
   note how long it took.

---

## Part I - Day-to-day operations

| Situation | What to do |
| --- | --- |
| A new company signs up and pays | Console: check the money arrived, then **Confirm**. The workspace is created and the admin emailed. |
| A company renews or changes plan | They request it under Configuration > Billing; you **Confirm** in the console when paid. Unpaid: 7 days grace, then read-only. |
| A company stops paying / abuse | Console > Manage > Suspend (reversible). |
| A company leaves | Optional export (`deploy/README.md` section 7), then Console > Cancel. Deleted automatically after 30 days. |
| A person asks for their data or erasure | That company's admin: Configuration > Privacy Requests. |
| You lost your authenticator phone | `dc --profile tools run --rm ops npm run tenancy -- platform:admin-reset-mfa --username ops` |
| List workspaces | `dc --profile tools run --rm ops npm run tenancy -- tenant:list` |
| Restore data | `deploy/README.md` section 5 (always into a new database first). |

### Updating the app (every release)
```sh
cd /opt/crm
git pull
dc build app ops
dc --profile tools run --rm ops npm run tenancy -- control:migrate
dc --profile tools run --rm ops npm run tenancy -- tenant:migrate --all
dc up -d
```
Migrations are **not** run automatically - always run the two `migrate`
commands before `up -d`. They stop at the first failure; fix it, then run them
again (they skip what is already done).

Before merging a release, CI (GitHub Actions) must be green: unit,
integration and browser tests, the dependency audit and the build.

---

## Part J - Recurring

| When | What |
| --- | --- |
| Weekly | Look at Sentry and at Dependabot pull requests; merge the green ones. |
| Monthly | Check the automatic restore drill heartbeat. Refresh `deploy/nginx/cloudflare-realip.conf`. |
| Quarterly | Restore one workspace by hand to a point in time and sign in to it. |
| Yearly | External penetration test. Review the legal documents. Rotate `JWT_SECRET` and the database passwords. |
