# Getting started

For a developer new to this project. It explains what runs where, takes you through a first run on your laptop
step by step (with the output you should see), and ends with a reference of settings, folders, commands and
common errors. Read [CONVENTIONS.md](CONVENTIONS.md) and [decisions.md](decisions.md) before changing code.

## 1. What runs where

Everything runs on your laptop (D89). Nothing is hosted yet.

```
Your laptop
├── Docker
│   └── container "esim-mysql": MySQL 8.0, port 3306 (only reachable from your laptop)
│       ├── esim_platform        the platform database
│       ├── esim_t_1             tenant 1's database (created by npm run db:setup)
│       ├── esimtest_platform    ┐ test databases, created by npm test
│       ├── esimtest_t_1         │ (dropped and recreated at the start of every run,
│       ├── esimtest_t_2         ┘  left in place afterwards)
│       └── esimverify_*         short-lived databases of the MySQL verification tests (dropped after each run)
└── Node.js
    └── the API (npm run start:dev): http://localhost:4000, base path /api/v1; docs at /api-docs (development)
```

| Database | Holds | MySQL user the API uses |
|---|---|---|
| `esim_platform` | Everything that is **not** one tenant's business data: the list of tenants and where their databases are (passwords encrypted), the login directory (which username/email belongs to which tenant), platform owner accounts, the permission catalogue and envelopes, migration reports, the platform audit log | `esim_platform_app` (read/write rows only) |
| `esim_t_1` | Tenant 1's own data: its users, resellers, assistants, staff roles, settings, audit log. From later phases also eSIMs, wallets, orders, usage. Every tenant gets its own `esim_t_<id>` | `esim_t_1` (read/write rows in this database only; random password, stored encrypted in the platform database) |
| `esimtest_*` | The same structure with test data (two tenants, so isolation between tenants can be tested) | test users of the same pattern |

Two more MySQL accounts exist:
- `esim_provisioner` (created by Docker on first start): creates databases and users and runs migrations. Only
  the npm scripts and the tests use it; the API refuses to start if it can see it (A41).
- `root`: MySQL's administrator. You don't need it.

**Yesim** is called only by `npm run yesim:smoke`, `npm run tenant:supplier` and the Yesim Postman collection
(§2.10), all read-only. Yesim
only accepts calls from our VPN's address, so that script needs the VPN connected (D90). Tests never call Yesim.

## 2. First run, step by step

### 2.1 Install the requirements

- **Node.js 24 or newer** (`node -v` prints `v24.x` or higher).
- **Docker Desktop**, running (the whale icon in the menu bar is steady).

```bash
npm install
```

Expected: ends with `added … packages`. A note that some packages "have install scripts not yet covered by
allowScripts" is fine: nothing we use needs them.

### 2.2 Create `.env` and `.env.scripts`

```bash
cp .env.example .env
cp .env.scripts.example .env.scripts
```

Open `.env` and fill in section 1 (**MUST CHANGE**). Generate the secrets with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"            # JWT_SECRET
node -e "console.log('k1:' + require('crypto').randomBytes(32).toString('base64'))" # TENANT_DB_ENC_KEYS
node -e "console.log('k1:' + require('crypto').randomBytes(32).toString('base64'))" # MFA_ENC_KEYS (a second, different key)
```

and choose a local password for the platform user inside `PLATFORM_DATABASE_URL` (letters, digits, `-`, `_`).
Set `SEED_TENANT_NAME` and `SEED_ADMIN_EMAIL`. `.env.scripts` needs no change.

Both files are git-ignored: they never get committed. Keep the Yesim test credentials in `.env` only (D91).

### 2.3 Start MySQL

```bash
npm run db:up
```

Expected (the first time it also downloads the MySQL image):

```
 Container esim-mysql  Started
 Container esim-mysql  Waiting
 Container esim-mysql  Healthy
```

`npm run db:down` stops it. Your data stays in the Docker volume `esim-mysql-data`;
`docker compose down -v` deletes it.

### 2.4 Set up the databases

```bash
npm run db:setup
```

This builds the code, creates `esim_platform` and its user, applies the migrations, writes the permission
catalogue, and provisions tenant 1 with its admin. Expected, after the build lines:

```
Platform database esim_platform migrated
Permission catalogue synced
Tenant 1 registered
Tenant 1: database esim_t_1 and its DML-only user created
Tenant 1: migrations applied (1)
Tenant 1: seeded through its own runtime user
Tenant 1: active
Tenant 1 active. Admin: admin
One-time admin password (shown once, must be changed at first login): <a random password>
```

**Write the one-time password down now**: it is shown only once. Running `db:setup` again is safe; it then ends
with `Tenants already exist: nothing provisioned.`

### 2.5 Run the tests

```bash
npm test
```

Takes about a minute. Expected at the end:

```
Test Suites: 22 passed, 22 total
Tests:       138 passed, 138 total
```

The tests use their own `esimtest_*` / `esimverify_*` databases; your `esim_platform` and `esim_t_1` are not
touched. They run one suite at a time on purpose (they share test accounts).

### 2.6 Start the API

```bash
npm run start:dev
```

Expected, among the startup lines:

```
LOG [PlatformPrismaService] Platform database connected
LOG [NestApplication] Nest application successfully started
LOG [Main] API listening on port 4000
```

Leave it running in its own terminal. Every request is logged as one line:
`LOG [HTTP] <request id> GET /health 200 5ms`. There's no auto-reload: stop it (Ctrl+C) and start it again
after a code change.

### 2.7 Check `/health`

```bash
curl http://localhost:4000/health
```

Expected:

```json
{"status":"ok","db":"up","version":"0.1.0","time":"2026-10-29T10:47:15.543Z","tenantsUnavailable":0}
```

`tenantsUnavailable` counts tenants that can't be served (for example, a failed migration). It should be 0.

### 2.8 Browse the API docs

While the API runs in development, open <http://localhost:4000/api-docs>: every route with its request and
response, who may call it and its errors (raw JSON at `/api-docs-json`). "Try it out" works from that page. For
Postman, see [postman/README.md](../postman/README.md).

### 2.9 Log in as the seeded admin and set up 2FA

There's no frontend yet, so use `curl` with a cookie file. Every `POST` must send an allowed `Origin` header
(CSRF protection, D15); without it you get `ORIGIN_NOT_ALLOWED`.

```bash
A=http://localhost:4000/api/v1; C=/tmp/esim-cookies; O='Origin: http://localhost:3000'; J='Content-Type: application/json'

# 1. Log in with the one-time password
curl -s -c $C -b $C -H "$O" -H "$J" -X POST $A/auth/login -d '{"username":"admin","password":"<one-time password>"}'
# -> {"mfaRequired":false}

# 2. Everything except your own account is blocked until you change the password
curl -s -b $C $A/users
# -> {"error":{"code":"PASSWORD_CHANGE_REQUIRED","message":"Change your password first"}}
curl -s -c $C -b $C -H "$O" -H "$J" -X POST $A/auth/change-password \
  -d '{"currentPassword":"<one-time password>","newPassword":"<new password, 10+ characters>"}'
# -> {"ok":true}

# 3. Who am I
curl -s -b $C $A/auth/me
# -> {"kind":"tenant","id":1,"username":"admin","role":"admin","mustChangePassword":false,"mfaEnabled":false,
#     "tenant":{"id":1,"name":"<SEED_TENANT_NAME>","currency":"EUR"},"permissions":{"dashboard":"view",...}}

# 4. Start 2FA setup: add the secret to an authenticator app (Google Authenticator, 1Password, ...)
curl -s -b $C -H "$O" -X POST $A/auth/mfa/totp/setup
# -> {"otpauthUrl":"otpauth://totp/eSIM%20Platform:admin?secret=<SECRET>&...","qrDataUrl":"data:image/png;base64,...","secret":"<SECRET>"}
#    Paste qrDataUrl into a browser address bar to see the QR code, or type the secret into the app.

# 5. Confirm with the 6-digit code from the app; keep the recovery codes somewhere safe (shown once)
curl -s -b $C -H "$O" -H "$J" -X POST $A/auth/mfa/totp/enable -d '{"code":"123456"}'
# -> {"recoveryCodes":["xxxxx-xxxxx", ... 10 codes]}

# 6. From now on, login has two steps
curl -s -c $C -b $C -H "$O" -X POST $A/auth/logout
curl -s -c $C -b $C -H "$O" -H "$J" -X POST $A/auth/login -d '{"username":"admin","password":"<new password>"}'
# -> {"mfaRequired":true,"methods":["totp","recovery"]}
curl -s -c $C -b $C -H "$O" -H "$J" -X POST $A/auth/mfa/verify -d '{"code":"<code from the app>"}'
# -> {"ok":true}
```

2FA is optional locally; it becomes required for every account from go-live (`MFA_REQUIRED_ENFORCED`, D86).
Logins are rate-limited to 5 per 15 minutes per username (successful ones count too); after 10 wrong
passwords in a row the account locks for 15 minutes (D93).

Emails (password links for new users, forgot-password) aren't sent yet: with `MAIL_TRANSPORT=log` they're
printed in the API's terminal as `[development mail] to …`, with the link.

### 2.10 The Yesim test account (when you have its details)

You type exactly **two** Yesim values (D98). Everything else (our reseller, the account, sponsor, network profile,
webhook secret) is discovered from Yesim or generated. Yesim has no login: the **token** plus our **VPN's
whitelisted IP** is the whole authentication (D90). Yesim web-portal usernames and passwords are never stored
anywhere (D96). We use only V1 commands (D97).

1. **Put `YESIM_URL` and `YESIM_TOKEN` in `.env`** (section 0), for example
   `YESIM_URL=https://ocs-api.yesim.app:7443/ocs-custo/as/v1`. Also fill in `SUPPLIER_TOKEN_ENC_KEYS` (section 1;
   it encrypts the stored token).
2. **Connect the VPN.** Check the account read-only:

   ```bash
   npm run yesim:smoke
   ```

   Expected: one line per step, ending `6/6 steps succeeded.` The first line shows what was discovered: reseller,
   account, sponsor, network profile. Without the VPN every step fails with
   `… check the VPN connection / whitelisted IP`.
3. **Store the connection** for tenant 1 (needs `npm run db:setup` done):

   ```bash
   npm run tenant:supplier -- --tenant 1 --from-env
   ```

   Expected:

   ```
   Discovering the Yesim account (read-only; the VPN must be connected)...
     reseller         <id>  <name>
     account          <id>  <name>
     sponsor          <id>  <name>
     network profile  <id>  <name>
   Tenant 1: Yesim connection created (token encrypted, writes off).

   Webhook URLs for the Yesim web interface. Shown ONCE: only a hash of the secret is stored.
     usage:        http://localhost:4000/webhooks/yesim/1/<secret>/usage
     eSIM status:  http://localhost:4000/webhooks/yesim/1/<secret>/esim-status
   ```

   Keep the webhook URLs for Phase 4 (replace `http://localhost:4000` with your tunnel's address, or pass
   `--public-url`). If the token has several accounts or network profiles, the script lists them and stops: run
   it again with `--account <id>` or `--network-profile <id>`. Later changes: `--refresh` re-runs discovery and
   stores a new token (the webhook secret stays; `--rotate-webhook-secret` makes a new one). Writes stay off
   (D92).
4. **Postman:** `npm run postman:env`, import `postman/yesim/Yesim_OCS_API.postman_collection.json` and
   `postman/local/Yesim_test_account.local.postman_environment.json`, set `yesimToken` in the **Current value**
   column only, and run the folder **0 Start here** (it fills every ID). Details: [postman/README.md](../postman/README.md).

## 3. Looking inside the databases (DBeaver or MySQL Workbench)

Create one connection per account below. All use **host `127.0.0.1`, port `3306`** (or your `MYSQL_PORT`).

| Connection | User | Password | Database | Sees |
|---|---|---|---|---|
| Platform (what the API sees) | `esim_platform_app` | the one in your `PLATFORM_DATABASE_URL` | `esim_platform` | the platform database only, rows only |
| Everything (admin) | `esim_provisioner` | `localprovisioner` (`MYSQL_PROVISIONER_PASSWORD`) | leave empty | every database: `esim_platform`, `esim_t_1`, `esimtest_*` |
| Tenant 1 / tests | use the "Everything" connection | | `esim_t_1`, `esimtest_t_1`, ... | |

Tenant database users (`esim_t_1`, ...) have random passwords stored encrypted in the platform database, so use
the provisioner connection to browse tenant databases. It can change anything: browse, don't edit. The
`audit_logs` and (later) `wallet_ledger` tables refuse updates and deletes by design.

Driver settings:
- **MySQL Workbench:** SSL tab, "Use SSL" = *If available* (the default) is fine.
- **DBeaver:** pick the "MySQL" driver (8.x). If it says *Public Key Retrieval is not allowed*, open Driver
  properties and set `useSSL=true` (preferred) or `allowPublicKeyRetrieval=true`. MySQL 8 needs an encrypted
  connection for a user's first login (A-DBTLS).
- Times are stored in UTC.

Useful tables to start with: `esim_platform.tenants`, `tenant_databases`, `login_identifiers`,
`tenant_features`, `role_envelopes`; in a tenant database `users`, `reseller_profiles`, `staff_roles`,
`audit_logs`.

## 4. Settings

**MUST** = change before the first run. **OPTIONAL** = change if you want to. **LEAVE DEFAULT** = only change
if you know why. "Later" = in `.env.example` already, but not read by the code until that phase.

### `.env`

| Setting | What it does | Locally | Example |
|---|---|---|---|
| `JWT_SECRET` | Signs session tokens; 32+ random characters | MUST | output of the `randomBytes(32)` command in §2.2 |
| `TENANT_DB_ENC_KEYS` | Key ring encrypting each tenant's database password | MUST | `k1:3q2+7w…=` |
| `MFA_ENC_KEYS` | Key ring encrypting TOTP secrets (use a different key) | MUST | `k1:Zx9…=` |
| `PLATFORM_DATABASE_URL` | Platform database and its runtime user; `db:setup` creates the user with this password | MUST (choose the password) | `mysql://esim_platform_app:my-local-pass@127.0.0.1:3306/esim_platform` |
| `SEED_TENANT_NAME` | Name of tenant 1, created by `db:setup` | MUST | `Acme Mobile` |
| `SEED_ADMIN_EMAIL` | Email of tenant 1's first admin | MUST | `you@example.com` |
| `MYSQL_PORT` | Port Docker publishes MySQL on (localhost only) | LEAVE DEFAULT | `3306` |
| `MYSQL_ROOT_PASSWORD` | MySQL root password, set when the container is first created | LEAVE DEFAULT | `localroot` |
| `MYSQL_PROVISIONER_PASSWORD` | Provisioner account password, set when the container is first created; must match `.env.scripts` | LEAVE DEFAULT | `localprovisioner` |
| `DB_TLS_CA_FILE` | CA file to verify the MySQL certificate; empty = encrypted without verification (A-DBTLS) | LEAVE DEFAULT (empty) | `/path/to/ca.pem` |
| `TEST_MYSQL_PROVISIONER_URL` | Account the tests use to create their databases | LEAVE DEFAULT | `mysql://esim_provisioner:localprovisioner@127.0.0.1:3306` |
| `SEED_ADMIN_USERNAME` | Username of tenant 1's first admin | OPTIONAL | `admin` |
| `SEED_TENANT_CURRENCY` | Tenant 1's currency | LEAVE DEFAULT | `EUR` |
| `NODE_ENV` | `development` or `test`; production is refused until SMTP exists (Phase 5) | LEAVE DEFAULT | `development` |
| `PORT` | API port | OPTIONAL | `4000` |
| `CORS_ORIGINS` | Frontend address(es), comma-separated; also the allowed `Origin` for changes | OPTIONAL | `http://localhost:3000` |
| `APP_BASE_URL` | Frontend address used in password links | OPTIONAL | `http://localhost:3000` |
| `JWT_TTL` | Session length (`15m`, `8h`, `1d`) | OPTIONAL | `8h` |
| `COOKIE_SAMESITE` | `Strict` or `Lax` | LEAVE DEFAULT | `Strict` |
| `COOKIE_DOMAIN` | Cookie domain; empty locally | LEAVE DEFAULT | (empty) |
| `MFA_REQUIRED_ENFORCED` | `true` = every account must set up 2FA before using the app (go-live, D86) | OPTIONAL | `false` |
| `MAIL_TRANSPORT` | `log` prints emails in the API console; `memory` is for tests | LEAVE DEFAULT | `log` |
| `MAIL_FROM` | Sender address (used from Phase 5) | LEAVE DEFAULT | `no-reply@localhost` |
| `PLATFORM_DB_POOL_SIZE` | Connections to the platform database | LEAVE DEFAULT | `5` |
| `TENANT_DB_HOST`, `TENANT_DB_PORT` | MySQL address stored for new tenants | LEAVE DEFAULT | `127.0.0.1`, `3306` |
| `TENANT_DB_PREFIX` | Tenant database/user name prefix (`esim_t_` + tenant ID) | LEAVE DEFAULT | `esim_t_` |
| `TENANT_DB_POOL_SIZE` | Connections per tenant database | LEAVE DEFAULT | `5` |
| `TENANT_CLIENT_MAX` | Most tenant databases open at once | LEAVE DEFAULT | `50` |
| `TENANT_CLIENT_IDLE_MS` | Close an unused tenant connection after this long | LEAVE DEFAULT | `600000` |
| `TENANT_REGISTRY_CACHE_S` | How long tenant details are cached (a suspension takes effect within this time) | LEAVE DEFAULT | `30` |
| `TENANT_DB_APP_HOST` | Host part of tenant MySQL users | LEAVE DEFAULT | `%` |
| `TENANT_DB_ENC_KEY_ID`, `MFA_ENC_KEY_ID` | Which key of the ring encrypts new values (key rotation) | LEAVE DEFAULT | `k1` |
| `RUN_JOBS` | `true` runs scheduled jobs (directory repair, housekeeping) in this process | OPTIONAL | `false` |
| `JOB_TENANT_CONCURRENCY` | Tenants a job processes at once | LEAVE DEFAULT | `1` |
| `JOB_LOCK_LEASE_S`, `JOB_LOCK_HEARTBEAT_S` | Job lock timing | LEAVE DEFAULT | `120`, `30` |
| `WEBHOOK_RATE_LIMIT_PER_MIN` | Rate limit for Yesim's webhooks (Phase 4) | LEAVE DEFAULT | `1000` |
| **Section 0: Yesim test account** | Exactly two typed values (D98); real values only in your local `.env` (D91). The rest is discovered by `tenant:supplier` | | |
| `YESIM_URL` | Full Yesim OCS API endpoint (V1, D97) | MUST for Yesim calls | `https://ocs-api.yesim.app:7443/ocs-custo/as/v1` |
| `YESIM_TOKEN` | API token (`?token=`); with the VPN's IP the whole authentication. **Secret** | MUST for Yesim calls | (from Yesim) |
| `SUPPLIER_TOKEN_ENC_KEYS` | Key ring encrypting the stored Yesim token (D44; a third, different key) | MUST before `tenant:supplier` | `k1:Qw7…=` |
| `YESIM_TIMEOUT_MS` | Smoke check timeout | LEAVE DEFAULT | `30000` |
| `YESIM_ALLOW_WRITES` | Master switch for Yesim writes; stays `false` (D92) | LEAVE DEFAULT | `false` |
| `YESIM_ACCOUNT_LABEL` | Label stored with the connection (`live-test` / `production`) | LEAVE DEFAULT | `live-test` |
| `YESIM_WEBHOOK_IPS`, `YESIM_DAILY_SALE_LIMIT`, `YESIM_MAX_TOTAL_SALES`, `YESIM_MAX_CONCURRENCY`, `YESIM_MIN_INTERVAL_MS`, `YESIM_CONNECT_TIMEOUT_MS`, `YESIM_LOG_RETENTION_DAYS`, `YESIM_LIST_SUBSCRIBER_FIELD_STYLE`, `SUPPLIER_TOKEN_ENC_KEY_ID` | Yesim client settings and guards ([architecture.md §6](architecture.md#6-yesim-integration)) | Later (Phase 2) | see `.env.example` |
| Section 8 of `.env.example` (`SALE_ESIM_SELECTION`, `RECONCILE_*`, `*_CRON`, `WEBAUTHN_*`, `SMTP_*`, ...) | Selling, jobs, passkeys and email | Later (Phases 3–5) | see `.env.example` |

### `.env.scripts`

| Setting | What it does | Locally | Example |
|---|---|---|---|
| `MYSQL_PROVISIONER_URL` | The provisioner account for `db:setup`, migrations and provisioning. Only the scripts read this file; the API refuses to start with this setting (A41) | LEAVE DEFAULT | `mysql://esim_provisioner:localprovisioner@127.0.0.1:3306` |

Settings already in your shell win over both files.

## 5. Map of `src/`

| Folder | What it's for |
|---|---|
| `src/` | `main.ts` starts the API; `bootstrap.ts` sets security headers, cookies, CORS and validation; `app.module.ts` wires everything |
| `src/config/` | Reads and checks the settings (`env.ts`) and defines the permission catalogue |
| `src/core/` | One module that provides the shared services (databases, permissions, audit, mail) everywhere |
| `src/prisma/` | Database access: the platform client, the tenant connection manager, `TenantDb` (the only way repositories reach a tenant database), the tenant guard |
| `src/generated/` | Prisma's generated database clients (created by the build, git-ignored) |
| `src/platform/` | Platform-database services: tenant registry, login directory, platform audit, boot checks, permission sync |
| `src/platform/provisioning/` | Creating tenants, their databases and MySQL users (scripts only) |
| `src/platform/migrations/` | Applying migrations to every tenant database (scripts only) |
| `src/platform/supplier/` | Storing a tenant's Yesim connection (`tenant:supplier`) |
| `src/suppliers/yesim/` | `YesimClient` (the only code that calls Yesim; read-only core until Phase 2), error mapping, account discovery |
| `src/common/audit/` | Writing audit log entries, with secrets masked |
| `src/common/context/` | Per-request context: request ID, who is acting, which tenant connection is held |
| `src/common/crypto/` | Encryption of stored secrets (AES-256-GCM) and token helpers |
| `src/common/decorators/` | Route markers: `@Public()`, `@Roles()`, `@RequirePermission()`, `@CurrentUser()`, ... |
| `src/common/filters/` | Turns every error into `{ "error": { "code", "message" } }` |
| `src/common/guards/` | Request checks in order: rate limit, Origin, login, account kind, role, permission |
| `src/common/interceptors/` | Request logging and the "every change must be audited" check |
| `src/common/mail/` | Outgoing mail (console output until Phase 5) |
| `src/common/permissions/` | Calculates each user's effective permissions (tenant ∩ role ∩ grants) |
| `src/common/scope/` | Builds the scope that limits which rows a user may see |
| `src/common/utils/` | Error classes and paging helpers |
| `src/jobs/` | Platform jobs: directory repair and housekeeping |
| `src/modules/auth/` | Login, logout, sessions, password change/reset, 2FA |
| `src/modules/users/` | Admin and staff accounts, username changes, 2FA reset |
| `src/modules/staff-roles/` | Staff roles and their permission grants; `GET /permissions/modules` |
| `src/modules/resellers/` | Resellers, their markup, and a reseller's own profile |
| `src/modules/assistants/` | Resellers' assistants and their permission toggles |
| `src/modules/settings/` | Tenant settings |
| `src/modules/audit-log/` | Reading the audit log |
| `src/modules/tenants/` | The platform owner's API: tenants, envelopes, migration reports |
| `src/modules/health/` | `GET /health` |

Each module follows the same pattern: `*.controller.ts` (routes) → `*.service.ts` (rules) →
`*.repository.ts` (the only code that queries the database), plus `dto/` (request shapes), `*.policy.ts`
(who may do what to a row) and `*.presenter.ts` (what's returned). Other top-level folders: `prisma/`
(schemas and migrations), `scripts/` (the commands below), `test/` (db and e2e suites), `docs/`.

## 6. npm scripts

| Command | What it does | When |
|---|---|---|
| `npm run db:up` | Starts MySQL in Docker and waits until it's ready | Start of the day, before tests or the API |
| `npm run db:down` | Stops MySQL (data is kept) | When you're done |
| `npm run db:setup` | Builds, creates/migrates the platform database, syncs permissions, provisions tenant 1 | First run; safe to repeat |
| `npm run start:dev` | Builds and starts the API | Whenever you want the API running |
| `npm start` | Starts the last build without rebuilding | After `npm run build` |
| `npm run build` | Generates the database clients and compiles to `dist/` | Run by the commands above; rarely by hand |
| `npm test` | All tests: unit, MySQL verification, end-to-end (needs `db:up`) | Before every commit |
| `npm run test:unit` | Unit tests only, no database | While coding |
| `npm run test:db` | MySQL verification tests only | After changing schemas or raw SQL |
| `npm run test:e2e` | End-to-end API tests only | After changing routes or rules |
| `npm run lint` | Code rules (no `any`, no unsafe raw SQL, bypasses need a reason) | Before every commit |
| `npm run typecheck` | TypeScript check of everything, tests included | Before every commit |
| `npm run migrate:platform` | Creates/migrates the platform database | After pulling a new platform migration |
| `npm run permissions:sync` | Writes the permission catalogue from code to the platform database | After the catalogue changes (the API refuses to start until you do) |
| `npm run migrate:tenants` | Migrates every tenant database; `-- --dry-run` shows what would change, `-- --tenant N` does one | After pulling a new tenant migration |
| `npm run tenant:provision -- --slug … --name … --currency EUR --admin-username … --admin-email …` | Creates another tenant (`--resume N`, `--abort N`) | When you need a second tenant |
| `npm run ops:reset-mfa -- --tenant N --user U --reason "…"` | Resets the 2FA of a tenant's only admin (D61) | Only-admin lockout |
| `npm run prisma:generate` | Regenerates the database clients | After editing a `schema.prisma` |
| `npm run postman:env` | Writes the local Postman environments (Yesim test account, our API) from `.env` into git-ignored `postman/local/`; prints names only (`-- --without-token` leaves the token out) | After filling in or changing `.env` |
| `npm run docs:openapi` | Exports the API description to `postman/esim-platform.openapi.json` (no database needed) | End of every phase, or after changing routes |
| `npm run schema:tenant -- <phase>` | Rebuilds `prisma/tenant/schema.prisma` for a phase from the design in `docs/schema-tenant.prisma` | When a new phase adds tenant tables |
| `npm run yesim:smoke` | Read-only check of the Yesim test account, with discovery (VPN needed) | Once `YESIM_URL` and `YESIM_TOKEN` are in `.env` |
| `npm run tenant:supplier -- --tenant 1 --from-env` | Discovers the Yesim account and stores tenant 1's connection: token encrypted, generated webhook secret (URLs shown once). `--refresh`, `--rotate-webhook-secret`, `--account`, `--network-profile`, `--public-url` | Once, after `db:setup`; `--refresh` after a token change |

Order when deploying (later): `migrate:platform` → `permissions:sync` → `migrate:tenants` → new code.

## 7. Common errors and fixes

| You see | Cause | Fix |
|---|---|---|
| `failed to connect to the docker API at unix:///…/docker.sock` or `Cannot connect to the Docker daemon` | Docker Desktop isn't running | Start Docker Desktop, wait for it to be ready, run `npm run db:up` again |
| `Bind for 127.0.0.1:3306 failed: port is already allocated` | Another MySQL is using port 3306 | Stop it, or set `MYSQL_PORT=3307` in `.env` and use port 3307 in every URL (`PLATFORM_DATABASE_URL`, `.env.scripts`, `TEST_MYSQL_PROVISIONER_URL`, `TENANT_DB_PORT`) |
| `listen EADDRINUSE: address already in use :::4000` | The API (or something else) is already running on that port | Stop the other process (Ctrl+C in its terminal), or change `PORT` |
| `Invalid configuration:` followed by a list | Missing or invalid settings in `.env` | Fix every item listed; §4 says what each setting needs |
| `MYSQL_PROVISIONER_URL is set: the API must never have the provisioner account` | The provisioner URL is in `.env` or your shell | Keep it only in `.env.scripts`; `unset MYSQL_PROVISIONER_URL` in your shell |
| `MYSQL_PROVISIONER_URL is required for this script` | `.env.scripts` is missing | `cp .env.scripts.example .env.scripts` |
| `pool failed to retrieve a connection from pool` / `ECONNREFUSED 127.0.0.1:3306` | MySQL isn't running or the URL is wrong | `npm run db:up`; check host, port and password in `PLATFORM_DATABASE_URL` |
| `Access denied for user 'esim_platform_app'` | `PLATFORM_DATABASE_URL`'s password changed after `db:setup` created the user | Run `npm run migrate:platform` (resets the user's password to the one in the URL) |
| `RSA public key is not available client side` / `Public Key Retrieval is not allowed` | A MySQL 8 login without TLS (A-DBTLS) | In your database tool enable SSL (§3); in the app, connections already use TLS |
| `self-signed certificate in certificate chain` | `DB_TLS_CA_FILE` is set, but the local MySQL has a self-signed certificate | Leave `DB_TLS_CA_FILE` empty locally |
| `The permission catalogue in the platform database is out of date` | The catalogue in code changed | `npm run permissions:sync` |
| `MySQL is not reachable … Start it with: npm run db:up` (tests) | MySQL isn't running | `npm run db:up` |
| `{"error":{"code":"ORIGIN_NOT_ALLOWED",…}}` | A `POST`/`PUT`/`PATCH`/`DELETE` without an allowed `Origin` header | Send `-H 'Origin: http://localhost:3000'` (or your `CORS_ORIGINS`) |
| `{"error":{"code":"RATE_LIMITED",…}}` on login | 5 logins per 15 minutes per username (successful ones count) | Wait, or restart the API locally (limits are kept in memory) |
| `{"error":{"code":"PASSWORD_CHANGE_REQUIRED",…}}` | First login with a one-time password | `POST /auth/change-password` (§2.9) |
| Login keeps failing with the right password | 10 wrong passwords locked the account for 15 minutes | Wait 15 minutes |
| `fetch failed (ECONNREFUSED) - check the VPN connection / whitelisted IP` or `Yesim code 9: … (check the VPN connection / whitelisted IP)` from `yesim:smoke` or `tenant:supplier` | The VPN isn't connected, or our address isn't whitelisted by Yesim (D90) | Connect the VPN and run it again |
| `Missing env: YESIM_URL, YESIM_TOKEN` from `yesim:smoke` | Not filled in (placeholders count as missing) | Fill in section 0 of your local `.env` only (D91) |
| `Several accounts: choose one with --account <id>` (or `--network-profile`) | The token sees more than one | Run again with the flag and one of the listed IDs |
| `SUPPLIER_TOKEN_ENC_KEYS is not set` from `tenant:supplier` | The token can't be stored without encryption (D44) | Generate a key as in §2.2 and set it in `.env` |
| `already has a Yesim connection: run again with --refresh` | `tenant:supplier` ran before | Add `--refresh` |
| Postman Yesim requests answer code 9 or time out | VPN not connected | Connect the VPN; Yesim only accepts our VPN's IP |
| Postman Yesim requests use an empty token | The token is only in *Initial value*, or the environment isn't selected | Select **Yesim test account (local)** and put the token in *Current value* |
