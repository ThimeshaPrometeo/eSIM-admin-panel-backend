# Configuration

`.env` holds only what must be set **now** ([`.env.example`](../.env.example), 12 settings; one file for the API and the scripts, D101). Every other setting
has a **code default** in [`src/config/env.ts`](../src/config/env.ts) and can still be overridden by an environment
variable (or a line in `.env`), but is not listed in `.env.example` (D99). When a later phase makes a setting
**required**, that phase adds it to `.env.example`.

The app validates everything once at start and refuses to start on a bad value, listing every problem.

## 1. Required now (`.env`)

| Setting | What it does | Local value |
|---|---|---|
| `PORT` | API port | `4000` |
| `APP_ORIGIN` | The frontend's address. It is the only allowed CORS origin and `Origin` header (CSRF, D15), the base of emailed links, and the passkey origin; the passkey relying-party ID is its hostname | `http://localhost:3000` |
| `JWT_SECRET` | Signs session tokens. **Secret** | `openssl rand -base64 32` |
| `ENCRYPTION_KEY` | Master key for stored secrets. **Secret**. A separate key is derived per purpose with HKDF-SHA256 (labels `tenant-db`, `supplier-token`, `mfa`); every ciphertext stores an internal key version (`v1`), so a rotation can be added later | `openssl rand -base64 32` |
| `MYSQL_ROOT_PASSWORD` | Root password of the local Docker MySQL (set when the container is first created) | `localroot` |
| `PLATFORM_DATABASE_URL` | Platform database and its runtime user. `db:setup` creates the user with this password; locally it is fixed to `localplatform` | `mysql://esim_platform_app:localplatform@127.0.0.1:3306/esim_platform` |
| `SEED_TENANT_NAME` | Name of tenant 1 (used once by `db:setup`) | your company |
| `SEED_ADMIN_EMAIL` | Email of tenant 1's first admin (used once by `db:setup`) | your email |
| `SEED_ADMIN_PASSWORD` | Optional first password for that admin (at least 10 characters; must be changed at first login). Empty: `db:setup` prints a one-time password | (empty) |
| `MYSQL_PROVISIONER_URL` | Provisioner account (creates databases and users, runs migrations). Only the npm scripts use it; the API drops it from its environment at start, and in production refuses to start if it's given (A41, D101) | `mysql://esim_provisioner:localprovisioner@127.0.0.1:3306` |
| `YESIM_URL` | Yesim OCS API endpoint, V1 (D97, D98) | `https://ocs-api.yesim.app:7443/ocs-custo/as/v1` |
| `YESIM_TOKEN` | Yesim API token. **Secret**. Only scripts read it; `tenant:supplier` stores it encrypted (D44) | from Yesim |



**Production** is refused until SMTP exists (Phase 5). Even then it refuses to start without `JWT_SECRET`,
`ENCRYPTION_KEY`, `PLATFORM_DATABASE_URL` and `DB_TLS_CA_FILE`, and 2FA is enforced by default.

**Changing `ENCRYPTION_KEY`** makes data encrypted with the old key unreadable (tenant DB passwords, TOTP secrets,
Yesim tokens). Locally that's throwaway data: run `npm run db:reset` (drops the Docker volume, starts MySQL,
runs `db:setup`), then `npm run tenant:supplier -- --tenant 1 --from-env` again.

## 2. Optional settings and their code defaults

"Phase" is the phase that first uses the setting. Settings marked *defined* have their default in the config
module already; their code arrives in that phase.

### App and sessions

| Setting | Default | Phase | What it does |
|---|---|---|---|
| `NODE_ENV` | `development` | 1 | `development`, `test` or `production` (production refused until Phase 5) |
| `JWT_TTL` | `8h` | 1 | Session length (`900`, `15m`, `8h`, `1d`) |
| `COOKIE_SAMESITE` | `Strict` | 1 | `Strict` or `Lax` |
| `COOKIE_DOMAIN` | (none) | 1 | Cookie domain once hosted |
| `MFA_REQUIRED_ENFORCED` | `false`; `true` in production | 1 | Every account must enrol 2FA before using the app (D86) |
| `MAIL_TRANSPORT` | `log` (`memory` under tests) | 1 | `log` prints emails in the API console; SMTP in Phase 5 |
| `MAIL_FROM` | `no-reply@localhost` | 5 (defined) | Sender address |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` | none, `587`, none, none | 5 (defined) | SMTP delivery |
| `WEBAUTHN_RP_NAME` | `eSIM Platform` | 5 (defined) | Name shown by passkey prompts (the RP ID and origin come from `APP_ORIGIN`) |
| `SEED_ADMIN_USERNAME` | `admin` | 1 | Username of tenant 1's first admin |
| `SEED_TENANT_CURRENCY` | `EUR` | 1 | Tenant 1's currency |

### Databases

| Setting | Default | Phase | What it does |
|---|---|---|---|
| `DB_TLS_CA_FILE` | (none: encrypted, not verified) | 1 | CA file to verify the MySQL certificate; **required in production** (A-DBTLS, D93) |
| `PLATFORM_DB_POOL_SIZE` | `5` | 1 | Connections to the platform database |
| `TENANT_DB_HOST`, `TENANT_DB_PORT` | `127.0.0.1`, `3306` | 1 | MySQL address stored for new tenants |
| `TENANT_DB_PREFIX` | `esim_t_` | 1 | Tenant database and MySQL user name prefix |
| `TENANT_DB_POOL_SIZE` | `5` | 1 | Connections per tenant database |
| `TENANT_CLIENT_MAX` | `50` | 1 | Most tenant databases open at once |
| `TENANT_CLIENT_IDLE_MS` | `600000` | 1 | Close an unused tenant connection after this long |
| `TENANT_REGISTRY_CACHE_S` | `30` | 1 | Tenant registry cache (a suspension takes effect within this time) |
| `TENANT_DB_APP_HOST` | `%` | 1 | Host part of tenant MySQL users |

### Jobs and rate limits

| Setting | Default | Phase | What it does |
|---|---|---|---|
| `RUN_JOBS` | `false` | 1 | Run scheduled jobs in this process (exactly one instance) |
| `JOB_TENANT_CONCURRENCY` | `1` | 1 | Tenants a job processes at once |
| `JOB_LOCK_LEASE_S`, `JOB_LOCK_HEARTBEAT_S` | `120`, `30` | 1 | Job lock timing |
| `PRICE_LIST_SYNC_CRON` | `10 2 * * *` | 2 (defined) | Yesim price sync (D85) |
| `FUNDING_QUEUE_CRON` | `*/5 * * * *` | 3 (defined) | Funding queue and package block/unblock |
| `USAGE_METER_CRON` | `*/15 * * * *` | 4 (defined) | 15-minute usage metering (D25) |
| `USAGE_RATING_CRON` | `0 1 * * *` | 4 (defined) | Daily per-network re-pricing (D78, D83) |
| `USAGE_POSTING_CRON` | `30 1 * * *` | 4 (defined) | Daily posting of final usage charges |
| `WEBHOOK_RATE_LIMIT_PER_MIN` | `1000` | 4 | Rate limit for Yesim's webhooks (D39) |

### Yesim client and sale guards

| Setting | Default | Phase | What it does |
|---|---|---|---|
| `YESIM_ACCOUNT_LABEL` | `live-test` | 1 (scripts) | Label stored with the connection (`live-test` / `production`) |
| `YESIM_TIMEOUT_MS` | `30000` | 1 (scripts) | Overall request timeout |
| `YESIM_DEBUG` | `false` | 1 (scripts) | `true`: `yesim:smoke` and `tenant:supplier` print each Yesim request (method, URL with the token masked, headers, exact JSON body) and Yesim's status; an error answer is printed in full. Never the token |
| `YESIM_CONNECT_TIMEOUT_MS` | `10000` | 2 (defined) | Connect timeout (a definite failure, D16) |
| `YESIM_ALLOW_WRITES` | `false` | 2 (defined) | Master switch for writes; stays `false` outside planned live tests (D92) |
| `YESIM_DAILY_SALE_LIMIT` | `3` | 3 (defined) | Ceiling on Yesim sale attempts per tenant per UTC day (D18) |
| `YESIM_MAX_TOTAL_SALES` | `15` | 3 (defined) | Lifetime cap on new-eSIM sales per Yesim account; `unlimited` in production (D18) |
| `YESIM_MAX_CONCURRENCY`, `YESIM_MIN_INTERVAL_MS` | `2`, `250` | 2 (defined) | Per-tenant rate limiter |
| `YESIM_LOG_RETENTION_DAYS` | `90` | 2 (defined) | Housekeeping of `yesim_api_logs` (D40) |
| `YESIM_WEBHOOK_IPS` | (empty: no allow-list) | 4 (defined) | Optional allow-list of Yesim's webhook IPs (D62) |
| `YESIM_LIST_SUBSCRIBER_FIELD_STYLE` | `prefix` | 3 (defined) | `listSubscriber` field names (Y5) |

### Selling, reconcile and usage

| Setting | Default | Phase | What it does |
|---|---|---|---|
| `SALE_ESIM_SELECTION` | `account` | 3 (defined) | `account` or `pool` (D1) |
| `POOL_LOW_THRESHOLD` | `20` | 3 (defined) | Pool low alert |
| `LOW_STOCK_THRESHOLD` | `50` | 3 (defined) | Inventory low alert |
| `ORDER_PENDING_STALE_MIN` | `5` | 3 (defined) | A pending order counts as stale after this long |
| `WAITING_PLAN_CANCEL_DAYS` | `30` | 3 (defined) | Unfunded plans cancelled after this long (D53; tenant setting overrides) |
| `PACKAGE_STATE_ALERT_MIN` | `15` | 3 (defined) | Package block/unblock drift alert |
| `RECONCILE_MIN_AGE_MIN` | `2` | 3 (defined) | Reconcile waits this long after a sale |
| `RECONCILE_CLOCK_SKEW_MIN` | `5` | 3 (defined) | Clock skew allowed when matching |
| `RECONCILE_MATCH_WINDOW_MIN` | `30` | 3 (defined) | Matching window after the sale |
| `RECONCILE_MAX_CANDIDATES` | `200` | 3 (defined) | Above this, auto-match goes manual (A3) |
| `RECONCILE_GIVE_UP_MIN` | `60` | 3 (defined) | Reconcile stops retrying and alerts |
| `USAGE_SYNC_GRACE_DAYS` | `3` | 4 (defined) | Days of usage re-read by `usageSync` |

### Local Docker, tests and scripts

| Setting | Default | Where | What it does |
|---|---|---|---|
| `MYSQL_PORT` | `3306` | `docker-compose.yml` | Port MySQL is published on (localhost only) |
| `MYSQL_PROVISIONER_PASSWORD` | `localprovisioner` | `docker-compose.yml` | Provisioner password, set when the container is first created; must match `MYSQL_PROVISIONER_URL` |
| `TEST_MYSQL_PROVISIONER_URL` | `mysql://esim_provisioner:localprovisioner@127.0.0.1:3306` | tests | Account the tests use for their own databases (built-in default; not in `.env`) |
| `PLATFORM_MIGRATE_URL`, `PLATFORM_DB_NAME`, `TENANT_MIGRATE_URL` | set by the scripts | Prisma configs | Internal: migration URLs passed to Prisma; never set by hand |

## 3. Removed settings (D99)

| Old | Now |
|---|---|
| `CORS_ORIGINS`, `APP_BASE_URL`, `WEBAUTHN_ORIGINS`, `WEBAUTHN_RP_ID` | `APP_ORIGIN` (RP ID = its hostname) |
| `TENANT_DB_ENC_KEYS`, `MFA_ENC_KEYS`, `SUPPLIER_TOKEN_ENC_KEYS` and their `*_KEY_ID` | `ENCRYPTION_KEY` (HKDF per purpose, internal version `v1`) |
| `YESIM_BASE_URL`, `YESIM_PATH`, `YESIM_V2_PATH`, `YESIM_ACCOUNT_ID`, `YESIM_RESELLER_*`, `YESIM_SPONSOR_*`, `YESIM_NETWORK_PROFILE_ID`, `YESIM_WEBHOOK_SECRET` | `YESIM_URL` + discovery by `tenant:supplier` (D97, D98) |
