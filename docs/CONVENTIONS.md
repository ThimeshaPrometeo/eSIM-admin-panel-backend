# Conventions

The short rulebook for this repository.

## Read first, before any work

1. **This file**, then **[decisions.md](decisions.md)**: every decision with its status. An `active` decision
   beats any other doc. A `superseded` one is history only.
2. Then only the docs your task touches:

   | Doc | For |
   |---|---|
   | [GETTING_STARTED.md](GETTING_STARTED.md) | First run on a laptop, settings, commands, common errors |
   | [../BUILD_SPEC.md](../BUILD_SPEC.md) | Requirements |
   | [TASKS.md](TASKS.md) | What's next, per phase |
   | [architecture.md](architecture.md) | Design |
   | [schema-platform.md](schema-platform.md), [schema-tenant.md](schema-tenant.md) | Databases |
   | [permissions.md](permissions.md) | Permissions |
   | [billing.md](billing.md) | Money |
   | [endpoints.md](endpoints.md) | Routes |
   | [open-questions.md](open-questions.md) | What's still undecided |
   | [live-test-plan.md](live-test-plan.md) | Manual Yesim tests |

3. **Never build on an open question as if it were decided.** Use the stated assumption, keep it isolated,
   and mention it in the phase summary.

**Keeping the docs right:**
- If a change breaks a rule here, change the rule here in the same commit (and say why), or don't make the
  change.
- A new or changed decision gets a new row in decisions.md first. Then update the affected docs in the same
  commit.
- Superseded docs are deleted once their content is in the current docs and decisions.md (D70); git
  history keeps earlier versions from the first commit on.
- Reference material (Yesim API docs, PDFs) lives in `docs/reference/`.
- **API docs come from the code.** Every route gets `@ApiTags` / `@ApiOperation` and a typed response, and every DTO
  field an `@ApiProperty`. Auth, roles, permissions, rate limits and the Origin header are documented automatically
  from the access decorators (`src/docs/openapi.ts`). Served at `/api-docs` in development only; exported with
  `npm run docs:openapi` at the end of every phase.

## Stack

- **NestJS + TypeScript (`strict`)** on Node.js LTS. **Prisma 7** on **MySQL 8.0.16+**.
- **Database per tenant (D22):** one platform database (`PlatformPrismaService`) plus one database per tenant
  (clients only from `TenantConnectionManager`). Two Prisma schemas, two generated clients, two migration
  histories.
- Validation: `class-validator` DTOs through a global `ValidationPipe` (whitelist, forbid unknown fields,
  transform).
- Auth: Passport JWT strategy (`@nestjs/passport` + `passport-jwt`) reading the httpOnly cookie; `bcrypt`.
- Config: `@nestjs/config`, validated at boot (fail fast). Jobs: `@nestjs/schedule`. Rate limits:
  `@nestjs/throttler`. Tests: Jest + `@nestjs/testing` + supertest.
- No `any`. `unknown` + narrowing instead. No `// @ts-ignore` without a linked reason.

## Modules and layers (one direction only)

Layout follows BUILD_SPEC section 3: `src/config`, `src/prisma`, `src/common/{guards,decorators,scope,filters,
interceptors,utils}`, `src/modules/<resource>` (the spec's list), `src/suppliers` (`supplier.interface.ts`,
`yesim/`), `src/jobs`, `prisma/`, `scripts/`, `test/`.

```
*.controller.ts -> *.service.ts -> *.repository.ts -> TenantDb.client(scope) -> that tenant's database
                        └──> Supplier (src/suppliers) -> YesimSupplier -> YesimClient -> Yesim OCS API
```

| Piece | Does | Never does |
|---|---|---|
| `*.module.ts` | One module per feature (`esims`, `orders`, `wallets`...). Exports only its **service** | Export repositories |
| `*.controller.ts` | HTTP only: routes, DTOs, guards/decorators. Passes `@CurrentUser()` and the DTO to one service method, returns its presenter output | Business logic, database access, Yesim |
| `*.service.ts` | Business rules, validation beyond DTOs, orchestration, transactions (`TenantDb.runInTx(scope, fn)`). Builds the `Scope` with `ScopeService.forUser(user)`. Policies, audit, supplier calls | Inject a Prisma client or `TenantConnectionManager`, write SQL, call `YesimClient` |
| `*.repository.ts` | **The only layer that queries the database**, incl. the few raw queries. Every tenant method takes the `Scope` (a system scope for jobs) and optional `tx`, and uses `tx ?? this.tenantDb.client(scope)` | Business decisions, choosing a tenant |
| `*.policy.ts` | Pure attribute rules: `(scope, resource) -> allow / deny reason` | I/O |
| `*.presenter.ts` | Role-shaped output. Converts `Decimal` -> string, `bigint` -> number/units, `Date` -> ISO | I/O |
| `dto/*.dto.ts` | Request shapes with class-validator decorators | Logic |
| `src/suppliers` | `supplier.interface.ts` (contract) + `SupplierRegistry.forTenant(tenantId)`; services depend on the interface | Business rules |
| `src/suppliers/yesim/YesimClient` | **The only code that sends commands to Yesim.** Logging, error mapping (`errors.ts`), write switch, throttling | Business rules |
| `src/jobs/*.job.ts` | Thin: run through `JobRunnerService`, call the owning service | Business logic |
| `src/common/utils/` | Pure helpers: units, money, dates, qr, errors (+ csv) | State, I/O |

Services call `this.suppliers.forTenant(scope.tenantId).sellEsim(...)`, never `YesimClient` and never a
Yesim command name. A module uses another module only through its exported service.

## Authorisation: guards, scope and policies

- **Guards, in the spec's order:** `JwtAuthGuard` (global, `@Public()` opts out) -> `RolesGuard` ->
  `PermissionsGuard`. Two user-independent global guards run before them: `ThrottlerGuard` (rate limits) and
  `OriginGuard` (CSRF Origin check, D15; `@SkipOriginCheck()` for webhooks).
- **Everything is authenticated by default.** Opt out only with `@Public()` (health, login, forgot/reset,
  webhooks).
- **Authentication:** the Passport `JwtStrategy.validate()` reloads the user once per request and rejects:
  - an inactive user;
  - a stale `token_version`;
  - a suspended tenant or reseller.

  `JwtAuthGuard` then allows only `@AllowPasswordChangeOnly()` routes while `mustChangePassword` is set.
- **RBA:** `@Roles('admin')` for role-only actions.
- **ABA, feature level:** `@RequirePermission('esims', 'manage')`, or with an array for "any of".
  `manage` implies `view`.
- **Effective permission = tenant envelope ∩ role envelope ∩ grants** (D23):
  - envelopes and the catalogue live in the platform DB, and the catalogue is defined in code and synced on
    deploy;
  - grants (staff roles, assistant toggles) live in the tenant DB;
  - it's calculated on every request and **never copied or stored**.

  Never hard-code a role's module set in a service; read it through `EffectivePermissionsService`. See
  [permissions.md](permissions.md).
- **ABA, data level:** `ScopeService` in repositories (which rows). Outside scope = 404.
- **Resource policies:** after a scoped load, `*.policy.ts` decides (403 with reason code, or 409 for state
  conflicts). Guards never load resources.

## Tenancy and scope (no exceptions)

- **Each tenant has its own database** (D22). The tenant ID comes only from the signed JWT, the login
  directory, the registry (jobs), the webhook URL checked against that tenant's secret, or `--tenant`
  (scripts). Never from a request body or query.
- **No default tenant connection.** No tenant DB URL in env, no injectable tenant client. Repositories get the
  client from `TenantDb.client(scope)`, which only returns a client already leased for `scope.tenantId`.
- **No transaction spans two databases.** Platform + tenant changes (user create, username change) use
  reserve -> commit -> confirm, repaired by `directoryReconcile`.
- Every business table still has `tenant_id` (FK to the tenant DB's one-row `tenant` table). Every query
  filters on it.
- `Scope` comes only from `ScopeService`:
  - `forUser(user)` in services, from `@CurrentUser()`;
  - `system(tenantId, job)` for jobs and webhooks.

  It's passed **explicitly** to every repository method. Repositories never read the request. No
  request-scoped providers.
- `kind: 'tenant'` (admin, staff, platform_owner) sees the whole tenant. `kind: 'reseller'` (reseller,
  assistant) also gets `resellerId`.
- Out-of-scope resource = **404**, never 403. Use `findFirst({ where: { id, ...scopeWhere } })`, never
  `findUnique({ where: { id } })`. Updates and deletes use `updateMany`/`deleteMany` with the scope.
- The Prisma tenant-guard extension, bound to each tenant client, rejects tenant-model queries whose `tenantId`
  is missing **or differs from the client's tenant**. Raw SQL must include `tenant_id` (static test).
- **Cross-tenant or system access only through an explicit, logged bypass (D41):**
  - `ScopeService.system(tenantId, reason)` for jobs and webhooks;
  - `PlatformAccess.crossTenant(reason)` for the login-directory lookup, registry lists and platform-owner
    work.

  A reason is mandatory and every use is logged. The tenant filter stays on as a second layer.
- Only `/api/v1/platform/*` (`@PlatformApi()`, `platform_owner`, `tenants` module) is cross-tenant, and it
  reads the **platform** database only, never tenant business data.

## Naming

- Files: `kebab-case` with Nest suffixes (`topup-requests.service.ts`). Classes: `PascalCase`. Prisma models:
  `PascalCase` singular, fields `camelCase`, mapped to **snake_case** tables/columns with `@@map`/`@map`.
  JSON API fields: `camelCase`.
- **"Top-up" means a wallet top-up, nothing else** (D26). Putting another plan on an eSIM is **"add plan"**
  (`add_plan`, `POST /esims/:id/plans`). Never name code, routes or columns `topup` for plans.
- **"Reseller" means OUR reseller.** Yesim's own "reseller" concept is the *supplier*: `resellerCost` from
  Yesim is stored as `supplierCost`, and Yesim's reseller ID is `yesimResellerId` (discovered, D98).
- Yesim identifiers keep a `yesim` prefix: `yesimSubscriberId`, `yesimEsimId`, `yesimPackageId`,
  `yesimTemplateId`, `yesimZoneId`, `yesimNetworkId`.

## Data types

- **Money:** Prisma `Decimal @db.Decimal(14, 4)` -> `Prisma.Decimal`. Arithmetic only through
  `common/utils/money.ts` (ROUND_HALF_UP, 2 dp for display), never JS `number`. The API returns money as
  strings with 2 decimals plus `currency`.
- **Data volume:** **bytes** as `BigInt @db.UnsignedBigInt` -> JS `bigint`. Convert to MB/GB/TB (binary,
  1 GB = 1024³ bytes) **only in presenters**, through `common/utils/units.ts`. `bigint` never reaches
  `JSON.stringify`.
- **IDs:** `Int @db.UnsignedInt` (JS `number`). `BigInt` only for append-heavy tables (`audit_logs`,
  `yesim_api_logs`, `webhook_events`, `usage_daily`, `usage_daily_country`, `notifications`), serialised as
  strings.
- **Currency:** one per tenant (`tenants.currency`, EUR for tenant 1). Every money row stores `currency`
  anyway. In v1 a currency other than the tenant's is rejected. No FX.
- **Time:** `DateTime @db.DateTime(3)` in **UTC**. MySQL server/session `time_zone = '+00:00'`. Raw SQL uses
  `UTC_TIMESTAMP(3)`, never `NOW()`. The API sends ISO-8601 with `Z`; the frontend converts.
- **Install status:** keep Yesim's raw ES2+ string (`installStatusRaw`) as the source of truth. The
  normalised `installStatus` comes only from an explicit mapping of **verified** values. Anything unknown ->
  `unknown`, logged. Never guess from GSMA state names.

## Transactions and locking

- `TenantDb.runInTx(scope, fn, { timeout })` wraps the tenant client's `$transaction` (interactive, READ
  COMMITTED). Repositories take `tx?: Tx`.
- **Balance and counter changes are single conditional updates (D42)**, never read-then-write:
  `updateMany({ where: { id, ..., availableAmount: { gte: x } }, data: { ...increment/decrement } })`, then
  require `count === 1`. This covers wallets (via `available_amount`), the sale cap, the daily counter, and
  state claims (`status: 'pending'` -> `'approved'`, draft -> issued, waiting -> active).
- **Raw SQL only where needed** (BUILD_SPEC section 2). At runtime that's two cases:
  - heavy report queries;
  - pool `FOR UPDATE SKIP LOCKED` (pool mode, A34).

  The wallet `SELECT ... FOR UPDATE` is no longer used (D42). See schema-tenant.md §3.3.
- Statement order, always: sale cap -> daily counter -> wallet -> pool row. Top-up approval: top-up row ->
  wallet -> holds. Document issue: draft -> sequence.
- Concurrency is proven, not assumed: the parallel holds/charges test on one wallet (D43) must stay green.
- **Never hold a transaction open while calling Yesim.**
- Raw SQL: `$queryRaw` tagged templates only, in repositories. `$queryRawUnsafe`/`$executeRawUnsafe` are
  banned by lint, with one exception: the provisioning DDL in `src/platform/provisioning/mysql-admin.ts`
  (identifiers can't be parameters; they're built from the numeric tenant ID and regex-checked). Use `UTC_TIMESTAMP(3)`, and set `updated_at` in raw UPDATEs.

## Money and ledger (D24, D25; [billing.md](billing.md))

- **Per MB after usage, with holds.** Assigning a plan places a **hold** for its maximum cost. Usage is
  charged against the hold, and the rest is released when the plan ends.
- **No refunds, ever.** A failed or unclear sale only releases (or cancels) its hold. There is no `refund`
  ledger type and no `refunded` status. Don't add one.
- **No wallet ever goes negative**, the house wallet included: CHECK keeps `available = balance − reserved`
  and all of them ≥ 0.
- **Not enough available (D46):**
  - an **add plan** waits as `awaiting_funds` and is **not created at Yesim** until funded;
  - an unfunded **new eSIM** may only use **first use** activation and is blocked at once.

  Funding runs oldest first, skipping ahead to the next plan that fits (D50).
- **Overshoot (D47):** usage that can't be covered becomes `outstanding_amount`. It's recovered first from the
  next credit, and new plans are refused while anything is outstanding.
- `wallet_ledger` is **append-only** (repository has no update/delete methods; a DB trigger refuses them).
  Types: `topup`, `usage_charge` (one row per hold per UTC day), `outstanding_recovery`, `adjustment`,
  `deposit`. Corrections are new rows.
- Every balance, reserved, available or outstanding change is a single conditional update (D42). Usage
  **accrual** never touches the wallet.
- Defaults marked "default, awaiting BA" in decisions.md (D50–D53) live in one service or setting each, so
  they're cheap to change.
- Usage is charged **per network** at rating time: Yesim €/MB × (1 + reseller markup) × (1 − discount) (D78).
  Only `PricingService` applies this formula. Every usage line records cost, markup, discount and price.
- Metering every 15 min is **provisional** (the zone's highest price). Only lines re-rated per network
  (`rated`) are posted.
- Usage on a network without a price is **never charged 0**; it goes to admin review (D75).
- Markup is per reseller, admin-only, audited (D76). Resellers never see Yesim cost or any markup.

## Idempotency

- `POST /orders/esim` and `POST /esims/:id/plans` (add plan) are `@Idempotent()`. `IdempotencyInterceptor` requires
  `Idempotency-Key`.
- Keys are per user and live 24 h. Same body returns the original result, a different body gets 422, and a
  key whose first request is still running gets 409.

## Documents (invoices, receipts, statements, credit notes)

- Numbers come only from `document_sequences`, locked inside the issuing transaction. Gap-free per tenant,
  type and year. Never autoincrement.
- Issued documents are immutable (repository refuses, DB triggers refuse). Corrections via credit note.

## eSIM actions

- **Status (D29):**
  - Resellers suspend/reactivate their own eSIMs.
  - Admins set the other statuses (`PATCH /esims/:id/status`).
  - **END_OF_LIFE is final for us**: only Yesim can re-enable it, and our API refuses any change away from it.
- Extend expiry, change limits, block/unblock: **admin/staff only** (`@Roles('admin','staff')` + `esims:manage`),
  and the DTO requires `reason`, which is stored in the audit row. Resellers get more data by **adding a plan**.
- Destructive actions (END_OF_LIFE, clean all packages, delete package): admin + `confirm: true`; they end the
  affected plans (holds settled).
- **Plan activation (D27):** `now` | `first_use` | `date`. The default is `first_use`.

## Yesim

- One endpoint, always `POST`, body `{ "<command>": <payload> }`, auth `?token=`. Paths come from config.
- Each tenant's Yesim connection is its `tenant_supplier_connections` row (platform DB). **The token is stored
  there encrypted (AES-256-GCM, key only in the server environment), never returned by any API, never logged,
  and decrypted only by `YesimClient`, per request or job (D44).** The webhook secret is stored as a SHA-256.
  Env guards are global ceilings: the stricter of env and the tenant row wins.
- `YESIM_ALLOW_WRITES=false` by default (and `allowWrites` false per tenant). `YesimClient` blocks write
  commands before any network call.
  Unknown commands count as writes (fail closed).
- Every call is logged to `yesim_api_logs` with the account label. The token, PIN/PUK and activation codes are
  never logged, even though PIN/PUK and install details **are** shown to authorised users (D28).
- **Unknown outcome is decided by allow-list, never by guessing.** For `affectPackageToSubscriber` only these
  are definite failures (order failed, hold released):
  - Yesim codes `1, 2, 6, 8, 9, 10, 11, 12, 14, 17, 100`.
  - Network errors proving the request never reached Yesim: `ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN`,
    `UND_ERR_CONNECT_TIMEOUT`, TLS certificate-verification errors.

  Everything else is `needs_check`. For other writes only code 18 and timeouts are unknown. Both lists live in
  `src/suppliers/yesim/errors.ts`.
- Reconcile matches on `tsassigned` within `[createdAt − RECONCILE_CLOCK_SKEW_MIN, createdAt +
  RECONCILE_MATCH_WINDOW_MIN]` and re-queries Yesim immediately before failing an order automatically.
- **eSIMs are scarce.** Guards:
  - writes off by default;
  - effective daily limit = min(`daily_sale_limit`, `YESIM_DAILY_SALE_LIMIT`), which is 3 on live-test;
  - lifetime cap `YESIM_MAX_TOTAL_SALES` (15 on live-test), kept in `sale_caps.used_count`, changed only by conditional updates (D42)
    -> 503 `SALE_CAP_REACHED`.
- **No test ever reaches a real Yesim account**, and no test needs the office network. The default `YESIM_FETCH` provider
  throws under `NODE_ENV=test`.
- **Yesim access needs the office network** (D100): Yesim whitelists our office's IP; there is no VPN. Every
  real call (smoke script, sync jobs, live tests, Postman) runs from the office. Connection errors and Yesim
  error 9 (`SRC_IP_NOT_AUTHORISED`) carry the hint "check you're on the office network (Yesim only accepts its IP)".
- **Credentials only in the local `.env`** (D91): the Yesim test account's token and IDs are never committed
  and never written into docs, logs or test fixtures. `.env.example` lists only the settings needed now; every
  other setting is a code default (`src/config/env.ts`, `docs/configuration.md`), and a phase adds a setting to
  `.env.example` only when it becomes required (D99). `.env` is git-ignored.
- **Yesim settings: two typed values, the rest discovered** (D96, D98): `YESIM_URL` and `YESIM_TOKEN` in section 0
  of the local `.env` (defined in `src/config/yesim-env.json`); `npm run tenant:supplier` discovers and stores the
  rest. V1 only (D97). Postman environments are generated from `.env` (`npm run postman:env`) into git-ignored
  `postman/local/`; committed Postman files keep empty values. Yesim web-portal usernames and passwords are never
  stored anywhere.
- Live testing is manual (`docs/live-test-plan.md`) and always starts with the read-only smoke script, with
  `YESIM_ALLOW_WRITES=false` (D92).
- Never re-implement something Yesim already does (stock, usage metering, package expiry, SM-DP+).

## Security

- Every input is a DTO validated by the global `ValidationPipe`. Unknown fields are rejected.
- Auth errors are generic ("Invalid credentials"). Forgot-password always answers 200.
- Presenters whitelist output. Never return password hashes, tokens, the Yesim token, reset tokens, TOTP
  secrets or recovery-code hashes.
- **PIN/PUK and manual install details** (SM-DP+ address, activation code, LPA) **are** returned to anyone
  with `esims:view` on that eSIM, resellers and assistants included (D28). PIN/PUK are read live, **never
  stored**, and every view is audit-logged (D56). Only through the eSIM endpoints;
  never in lists, logs or audit JSON; responses `Cache-Control: no-store`.
- **2FA (D32, D59–D61):**
  - TOTP with recovery codes in Phase 1; passkeys in a later phase, before go-live. A passkey login replaces
    password + 2FA, and every account keeps a password.
  - **Required for every account** (admin, staff, reseller, assistant, platform_owner) **from go-live**
    (`MFA_REQUIRED_ENFORCED`, D86). A passkey may replace password + 2FA.
  - Another admin resets 2FA with a reason (audited); the only-admin case goes through the platform owner's
    ops script.
- **Webhooks** skip the Origin check and have a high rate limit (D39); they're protected by the secret path
  and the optional Yesim IP allow-list (D62).
- Not in v1 (D34): **user** IP whitelisting, reseller API, payment gateways. Don't build hooks for them beyond what's
  documented.
- **Audit:** every create/update/delete and every Yesim write writes an `audit_logs` row.
  - Services call `AuditService.record({ action, entity, before, after }, tx)` in the same transaction as the
    change (masked values).
  - The global `AuditLogInterceptor` provides actor/IP/request ID through an `AsyncLocalStorage` context, and
    fails tests if a mutating request recorded no audit entry.

## Errors

- Throw `AppError` subclasses (`common/errors`). `AppExceptionFilter` shapes every error as
  `{ "error": { "code": "STRING_CODE", "message": "...", "details"? } }`. No stack traces to clients.
- Repositories translate Prisma errors (`P2002` -> 409, `P2025` -> 404). Prisma error types never leave a
  repository.

## Tests

- Unit specs sit next to the file (`esims.service.spec.ts`): services mock repositories and `Supplier`, and
  `YesimClient` specs override `YESIM_FETCH`.
- Repository specs run against disposable MySQL test DBs (the spec's "test database" option): a test platform
  DB and two tenant DBs (`esimtest_t_1`, `esimtest_t_2`) created by the real provisioning code, each with its
  own MySQL user. Raw SQL, locks, triggers, CHECKs and grants must be tested for real.
- Connection isolation tests prove a tenant-1 user can never get a tenant-2 connection (architecture §11).
- **Billing invariants** (`balance = Σ ledger`, `0 ≤ reserved ≤ balance`, oldest-first funding, no refunds)
  are tested after every step of random operation sequences.
- E2E (`test/e2e`) runs the full app with supertest. Every resource has tenant-isolation tests (tenant A vs B,
  reseller A vs B) for read **and** write.

## Database changes

- Two histories: `prisma/platform/` (applied once) and `prisma/tenant/` (applied to **every** tenant DB by
  `npm run migrate:tenants`, which stops at the first failing tenant and records every tenant's version).
  Order: platform -> tenants -> deploy code.
- Prisma Migrate, forward-only. Generate with `--create-only`, append the phase's raw SQL (CHECKs, triggers),
  then apply. Migrations run with the provisioner account, never a tenant's runtime user.
- **Tenant migrations are expand-only** within a release (no drops or renames); removing something takes two
  releases.
- Never edit a merged migration. Fix forward.
- Prisma can't express CHECK constraints, triggers or locking reads. Those live in migrations or repositories
  and are listed in `schema-platform.md` / `schema-tenant.md` (§3 each).
- Development runs on local MySQL 8.0 in Docker with `log_bin_trust_function_creators=1` (D89). Triggers on a
  hosted MySQL may need the same flag or the host's equivalent: confirm when hosting is chosen (D38).
- Deploy order: `migrate:platform` -> `permissions:sync` -> `migrate:tenants` -> new code.

## Scripts and jobs

- `scripts/` (`run-job.ts`, `provision-tenant.ts`, `migrate-tenants.ts`, `permissions-sync.ts`, `tenant-supplier.ts`,
  `rotate-tenant-credentials.ts`, `ops-reset-mfa.ts`, `yesim-smoke.ts`; Nest standalone application context) are manual. Nothing
  runs them automatically. Only they may use `MYSQL_PROVISIONER_URL`; the API drops it at start, and refuses it in production (D101).
- Jobs run **tenant by tenant**, each on its own connection and supplier settings; one tenant's failure doesn't
  stop the others.
- `housekeeping` deletes **only temporary data** (D40):
  - expired idempotency keys;
  - used or expired reset tokens and auth challenges;
  - `yesim_api_logs` older than `YESIM_LOG_RETENTION_DAYS` (90).

  **Never** ledger, holds, usage charges, audit logs, orders, documents or webhook events.
- Jobs run through `JobRunnerService`: a lease lock in `job_locks` (not `GET_LOCK`) so a job never runs twice
  in parallel, plus a `job_runs` row. Cron is registered only when `RUN_JOBS=true`.
