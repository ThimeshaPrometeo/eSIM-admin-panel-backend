# Architecture

Backend for the multi-tenant eSIM management platform. JSON API only, consumed by a separate React frontend.
Built with **NestJS + TypeScript (strict) + Prisma on MySQL**, with **one database per tenant** plus a
platform (control) database (D22, [§14](#14-database-per-tenant-d22)).
Requirements: [BUILD_SPEC.md](../BUILD_SPEC.md). **Read first:** [CONVENTIONS.md](CONVENTIONS.md) and
[decisions.md](decisions.md). Schemas: [schema-platform.md](schema-platform.md),
[schema-tenant.md](schema-tenant.md). Billing: [billing.md](billing.md). Permissions:
[permissions.md](permissions.md). Routes: [endpoints.md](endpoints.md). Open points:
[open-questions.md](open-questions.md). Live testing: [live-test-plan.md](live-test-plan.md). Work list:
[TASKS.md](TASKS.md).

## 1. Responsibilities

| Yesim owns (we never rebuild it) | We own |
|---|---|
| eSIM stock, profiles, SM-DP+ | Tenants, users, roles, permissions |
| Package templates and packages on eSIMs | Resellers, assistants, customers |
| Usage metering, package expiry, throttling | Per-MB rates (price lists, markup), discounts, reseller plans |
| eSIM status (ACTIVE, SUSPENDED...) | Wallets, holds, usage charges, ledger, wallet top-up requests, orders |
| Coverage (zones, operators) | Which eSIM belongs to which reseller / customer |
| | Mirrors of Yesim data for fast, scoped reporting |
| | Invoices, alerts, notifications, audit log |

Each tenant sells from **one Yesim account**, set in that tenant's `tenant_supplier_connections` row in the
platform database, with the token encrypted at rest (D44). Tenant 1's row is written from the `YESIM_*` env at
setup. A Yesim account belongs to one tenant only.
Yesim knows nothing about our resellers. Ownership exists only in the tenant's `esims` table.

## 2. Stack

As set by BUILD_SPEC section 2. Pinned in Phase 1 (`package.json`): Node.js 24+, NestJS 11.2, Prisma 7.10.1,
TypeScript 6.0, Jest 30. **NestJS 11, not 12:** NestJS 12 is published as ESM only, which the CommonJS build
and Jest can't load without experimental flags. **TOTP is our own RFC 6238 code** (`modules/auth/totp.ts`,
checked against the RFC test vectors): `otplib` 13 depends on an ESM-only package for the same reason.

| Concern | Choice |
|---|---|
| Runtime | Node.js LTS |
| Framework | NestJS 11 (CommonJS), Express adapter |
| Language | TypeScript, `strict: true` (plus `noUncheckedIndexedAccess`, `noImplicitOverride`) |
| ORM | Prisma 7 (stable 7.10.x, not the 8.0 RC): `prisma-client` generator, two schemas with outputs `src/generated/platform` and `src/generated/tenant`, one `prisma.config.ts` each, MySQL through the `@prisma/adapter-mariadb` driver adapter |
| Database | MySQL 8.0.16+ (enforced CHECKs), server `time_zone = '+00:00'`. **One platform database + one database per tenant**, each tenant with its own MySQL user; all on one server in v1 (D22) |
| Prisma clients | Two schemas, two generated clients: `PlatformPrismaClient` (one instance) and `TenantPrismaClient` (one instance per tenant, from `TenantConnectionManager` only) |
| Validation | `class-validator` + `class-transformer` DTOs, global `ValidationPipe({ whitelist, forbidNonWhitelisted, transform })` |
| Config | `@nestjs/config`, env validated at boot (fails fast), typed namespaces: app, database, auth, yesim (+ jobs, mail) |
| Auth | **Passport JWT strategy** (`@nestjs/passport`, `passport-jwt`) with a cookie extractor for the httpOnly `esim_session` cookie. `@nestjs/jwt` signs. `bcrypt` for passwords |
| Rate limits | `@nestjs/throttler`, named throttlers (login, password, forgot, webhook, default) |
| Jobs | `@nestjs/schedule` (`@Cron` + `SchedulerRegistry` for configurable expressions) |
| Security headers / CORS | `helmet`. `app.enableCors({ origin, credentials: true })` |
| Email / PDF / QR | `nodemailer`, `pdfkit`, `qrcode` (behind `common/utils/qr`) |
| Money | `Prisma.Decimal`, never JS floats |
| Tests | Jest + `@nestjs/testing` (unit, `*.spec.ts` next to code) and supertest (e2e in `test/`) |

## 3. Project layout

The BUILD_SPEC section 3 tree, with the files each folder holds. Items beyond the spec's list are marked
*(+)*, with the reason.

```
src/
  main.ts                       helmet, cookie-parser, body limit, CORS, global ValidationPipe, exception filter,
                                interceptors, global prefix api/v1, BigInt-safe JSON replacer
  app.module.ts                 ScheduleModule.forRoot() only when RUN_JOBS=true
  generated/platform/           Prisma client for the platform DB (generated, git-ignored)
  generated/tenant/             Prisma client for tenant DBs (generated, git-ignored)
  config/                       app.config.ts  database.config.ts (platform URL, tenant pool limits)  auth.config.ts  yesim.config.ts
                                jobs.config.ts (+)  mail.config.ts (+)  env.validation.ts
                                permission-catalogue.ts (modules + default role envelopes; synced to the platform DB, D23)
  prisma/                       prisma.module.ts
                                platform-prisma.service.ts (PlatformPrismaService: the one platform client)
                                tenant-connection-manager.ts (TenantConnectionManager, §14.2)
                                tenant-db.service.ts (TenantDb: client(scope), runInTx(scope, fn), §14.3)
                                tenant-guard.extension.ts (+ second layer, section 10)  tx.ts (Tx type)
                                tenant-schema-version.ts (generated: newest tenant migration name)
  platform/ (+)                 platform-wide services, no HTTP (the HTTP side is modules/tenants):
                                tenant-registry.service.ts (cached tenants + tenant_databases reads)
                                db-credentials.crypto.ts (AES-256-GCM)  login-directory.service.ts (§14.4)
                                tenant-job-runner.service.ts (§14.7)  platform-audit.service.ts
                                provisioning/ provisioner.ts  mysql-admin.ts  tenant-seed.ts (scripts only, §14.6)
                                migrations/ tenant-migrator.ts (scripts only, §14.5)
  common/
    guards/                     jwt-auth.guard.ts  roles.guard.ts  permissions.guard.ts
                                origin.guard.ts (+ CSRF, D15)  webhook-secret.guard.ts (+)  mfa-cookie.guard.ts (+ Phase 5)
                                principal-kind.guard.ts (+ platform vs tenant tokens, §14.3)
                                jwt.strategy.ts (Passport)  effective-permissions.service.ts (D23) (tenant ∩ role ∩ grants, per request, D23)
    decorators/                 @Public()  @Roles()  @RequirePermission(module, level)  @CurrentUser()
                                @AllowPasswordChangeOnly() (+)  @AllowMfaEnrolmentOnly() (+ D32)  @SkipOriginCheck() (+)
                                @Idempotent() (+)  @PlatformApi() (+)
    scope/                      scope.types.ts (Scope)  scope.service.ts (ScopeService)
    filters/                    app-exception.filter.ts
    interceptors/               audit-log.interceptor.ts  request-logging.interceptor.ts
                                idempotency.interceptor.ts (+ D13)
    audit/ (+)                  audit-context.ts (AsyncLocalStorage)  audit.service.ts (AuditService.record)
    utils/                      units.ts  money.ts  dates.ts  qr.ts  errors.ts (AppError + subclasses)  csv.ts (+)
  modules/                      one folder per resource (BUILD_SPEC list):
    auth  users  tenants  staff-roles  resellers  assistants  customers  plans  reseller-plans
    discounts  coverage  esims  orders  wallets  topup-requests  inventory  usage  dashboard
    alerts  notifications  invoices  settings  audit-log  webhooks  yesim-admin  health
    price-lists (+ D33: price list import, current price list, PricingService)
  suppliers/
    supplier.interface.ts       Supplier contract + SUPPLIER_REGISTRY token
    supplier.registry.ts        forTenant(tenantId) -> Supplier
    suppliers.module.ts
    yesim/                      yesim.client.ts (YesimClient: the ONLY code that calls Yesim)
                                yesim.supplier.ts (YesimSupplier implements Supplier)  yesim.mapper.ts  errors.ts
  jobs/                         jobs.module.ts  job-runner.service.ts  job-lock.repository.ts  job-runs.repository.ts
                                catalog-sync.job.ts  inventory-sync.job.ts  usage-sync.job.ts  package-sync.job.ts
                                reconcile-orders.job.ts  pool-sync.job.ts (+ D1)  housekeeping.job.ts (+ D13)
                                usage-meter.job.ts  usage-posting.job.ts  funding-queue.job.ts  billing-verify.job.ts (+ D24/D25)
                                directory-reconcile.job.ts (+ platform, §14.4)  platform-housekeeping.job.ts (+ platform)
prisma/
  platform/                     schema.prisma  migrations/  prisma.config.ts  seed.ts (optional platform_owner)
  tenant/                       schema.prisma  migrations/  prisma.config.ts (URL injected per tenant by the runner)
scripts/                        run-job.ts (npm run job -- <name> --tenant 1 | --all-tenants [--from --to])
                                provision-tenant.ts (npm run tenant:provision, §14.6)
                                permissions-sync.ts (npm run permissions:sync, D23, deploy step)
                                migrate-tenants.ts (npm run migrate:tenants, §14.5)
                                tenant-supplier.ts (npm run tenant:supplier: write a tenant's supplier connection, token encrypted)
                                ops-reset-mfa.ts (npm run ops:reset-mfa: platform owner, only-admin lockout, D61)
                                rotate-tenant-credentials.ts (DB password or encryption key)
                                yesim-smoke.ts (Phase 2 port of yesim-smoke.js)  yesim-smoke.js (until Phase 2)
test/                           e2e/*.e2e-spec.ts  fixtures/  setup/ (provisions the test platform DB + two tenant DBs, Yesim fetch override)
```

Where the extra responsibilities live, all inside the spec's module list:

| Responsibility | Module |
|---|---|
| Effective permissions + `GET /permissions/modules` | `common/guards` (service) + `staff-roles` (endpoint) |
| Per-network pricing (`PricingService`: markup, discount, retail markup), price list sync from Yesim's API and download, zone checks (D72–D85) | `price-lists` (+, D33) |
| Holds, funding queue, usage charges, posting, billing verify (D24) | `wallets` (`HoldsService`, `FundingService`, `UsageChargesService`) |
| Usage metering (calls the supplier, feeds `UsageChargesService`) | `usage` (`UsageMeterService`) |
| Finance reports: Yesim cost, profit, reconciliation (D64) | `dashboard` (`ReportsController`, `FinanceReportsService`) |
| Package block/unblock enforcer | `esims` (`PackageStateEnforcer`) |
| 2FA (TOTP), passkeys (WebAuthn), recovery codes (D32) | `auth` (`MfaService`, `PasskeyService`) |
| eSIM pool (pool mode) | `inventory` |
| Wallet ledger + transactions endpoints | `wallets` |
| New eSIM / add plan / reconcile orchestration | `orders` (`OrdersService`, `ReconcileService`) |
| Documents (invoice, receipt, statement, credit note) | `invoices` |
| Email sending | `notifications` (`MailService`) |
| Yesim connection page, Yesim API logs, job runs, "run job now" | `yesim-admin` |
| Platform-owner tenant management (registry, supplier configs, migration reports) | `tenants` (HTTP) + `src/platform` (services) |
| Login directory (username/email -> tenant) | `src/platform` (`LoginDirectoryService`), used by `auth`, `users`, `resellers`, `assistants` |

A typical module:

```
modules/esims/
  esims.module.ts
  esims.controller.ts          HTTP only: routes, DTOs, guards/decorators; passes @CurrentUser() to the service
  esims.service.ts             business rules, scope from ScopeService, policies, transactions, supplier calls
  esims.repository.ts          the only DB access for this module; every method takes the Scope (+ optional tx)
  esims.policy.ts              pure attribute rules on a loaded resource (e.g. who may extend a package)
  esims.presenter.ts           entity -> response JSON, shaped by role (no cost / PIN / PUK for resellers)
  dto/                         class-validator request and query DTOs
  esims.service.spec.ts        unit: mocks the repository and the Supplier
  esims.repository.spec.ts     against the test database
```

## 4. Layers and rules

```
*.controller.ts ──> *.service.ts ──> *.repository.ts ──> TenantDb.client(scope) ──> that tenant's MySQL database
                        │                                 (TenantConnectionManager)
                        └──> Supplier (SupplierRegistry.forTenant) ──> YesimSupplier ──> YesimClient ──> Yesim OCS API

platform repositories (src/platform, modules/tenants, auth's directory lookup) ──> PlatformPrismaService ──> platform DB
```

| Layer | Does | Never does |
|---|---|---|
| Controller | Routes, DTOs, guards and decorators (`@Roles`, `@RequirePermission`). Passes `@CurrentUser()` and the DTO to one service method. Returns the service's presenter output | Business logic, database access, Yesim |
| Service | Business rules, validation beyond DTOs, orchestration, transactions (`TenantDb.runInTx(scope, fn)`). Builds the `Scope` via `ScopeService.forUser(user)`. Policies, audit, supplier calls | Inject a Prisma client or `TenantConnectionManager`, write SQL, call `YesimClient` |
| Repository | **The only layer that queries the database** (incl. the few raw SQL statements). Every tenant repository method takes the `Scope` (or a system scope for jobs) and an optional `tx`, and gets its client with `tx ?? this.tenantDb.client(scope)`, so the database is always the scope's tenant's | Business decisions, HTTP, choosing a tenant |
| Policy (`*.policy.ts`) | Pure functions `(scope, resource) -> allow / deny reason`. Part of the service layer | I/O |
| Presenter (`*.presenter.ts`) | Shapes output per role. Converts `Decimal` -> string, `bigint` bytes -> number/units, `Date` -> ISO | I/O |
| Supplier | `Supplier` interface + `SupplierRegistry.forTenant()`. `YesimSupplier` maps our calls to Yesim commands | Business rules |
| `YesimClient` | **The only code that sends commands to Yesim.** Write switch, logging, error mapping, throttling | Business rules |

Cross-module rule: a module uses another module only through its **exported service**, never its repository.
Shared orchestration (`WalletService`, `PricingService`, `AuditService`, `InvoicesService`, `OrdersService`)
is exported from its module. The sell flow is used by a controller, by `ReconcileService` (jobs) and by admin
resolve actions: one implementation, three callers.

## 5. Request pipeline

```
Express middleware (main.ts): helmet -> cookie-parser -> json body (100 kb) -> CORS (exact origins, credentials)
Global guards (APP_GUARD), in this order:
  ThrottlerGuard (+)     rate limits (BUILD_SPEC section 2); @Throttle(name) per route
  OriginGuard (+)        CSRF for cookie auth (D15): POST/PUT/PATCH/DELETE need an allowed Origin; @SkipOriginCheck() for webhooks
  JwtAuthGuard           BUILD_SPEC: global, @Public() opts out. Passport 'jwt' strategy; tenant connection + subject checks (5.1)
  PrincipalKindGuard (+) platform tokens only on @PlatformApi() controllers, tenant tokens never there (§14.3)
  RolesGuard             RBA: @Roles(...)
  PermissionsGuard       ABA (feature level): @RequirePermission(module, 'view' | 'manage')
Interceptors (global): RequestLoggingInterceptor, AuditLogInterceptor; route-level: IdempotencyInterceptor (@Idempotent())
Pipes: global ValidationPipe; ParseIntPipe on :id params
Controller -> Service (ScopeService builds the Scope; data-level ABA in repositories; resource policies) -> Repository
Exception filter: AppExceptionFilter -> { "error": { "code", "message", "details"? } }; no stack traces
```

The spec's three guards run in the spec's order. The two extra guards run first because they don't depend on
the user: rate limiting and the CSRF Origin check. `PrincipalKindGuard` runs right after authentication,
because it only needs the token's kind.

### 5.1 Authentication: Passport `JwtStrategy` + `JwtAuthGuard`
- `JwtStrategy` (`passport-jwt`) uses a cookie extractor: it reads the JWT from the httpOnly `esim_session`
  cookie, HS256 with `JWT_SECRET`, TTL `JWT_TTL` (default 8 h). Claims: `sub`, `kind` (`tenant` | `platform`),
  `tid` (tenant tokens only), `role`, `rid`, `tv`. `sub` is the user's ID **inside its own database**.
- `validate(payload)` for a **tenant** token (details in §14.3):
  1. `TenantConnectionManager.acquire(tid)`: the tenant must be `active` in the registry with an up-to-date
     schema. Suspended or unknown -> generic 401; schema behind or failed -> 503 `TENANT_MAINTENANCE`.
  2. **One read in that tenant's DB** (through `AuthService` -> `UsersRepository`, scope `system(tid)`):
     `users WHERE id = sub AND tenant_id = tid`. Generic 401 unless:
     - the user is `active`;
     - `token_version = tv`;
     - the user's reseller profile is `active` (for reseller and assistant).
- For a **platform** token: one read of `platform_users` in the platform DB (`active`, `token_version`). No
  tenant connection is opened.

  This makes logout-everywhere, password change, deactivation and suspension take effect at once (tenant
  suspension within the registry cache TTL, `TENANT_REGISTRY_CACHE_S`, default 30 s). It returns
  `AuthUser = { kind: 'tenant', id, tenantId, role, resellerId, staffRoleId, mustChangePassword }` or
  `{ kind: 'platform', id, role: 'platform_owner', mustChangePassword }`, which becomes `req.user` and
  `@CurrentUser()`.
- `JwtAuthGuard` extends `AuthGuard('jwt')`:
  - skips `@Public()` routes;
  - after authentication, if `mustChangePassword` is true, allows only `@AllowPasswordChangeOnly()` routes
    (`/auth/me`, `/auth/change-password`, `/auth/logout`). Everything else gets 403 `PASSWORD_CHANGE_REQUIRED`.
  - then, **when `MFA_REQUIRED_ENFORCED=true`** (set from go-live, D60), if the role **requires 2FA** and the
    user hasn't enrolled (`mfaEnrolledAt` null), allows only `@AllowMfaEnrolmentOnly()` routes. Required for
    **every account**: admin, staff, reseller, assistant and platform_owner (D86). Allowed routes: (`/auth/me`, `/auth/mfa/*`,
    `/auth/passkeys/*` registration, `/auth/logout`). Everything else gets 403 `MFA_ENROLMENT_REQUIRED`.
- **Second factor at login (D32):**
  - For a user with 2FA enrolled, the password step returns
    `{ mfaRequired: true, methods: ['totp', 'recovery'] }` and a 5-minute `esim_mfa` cookie that references an
    `auth_challenges` row (no session yet).
  - `POST /auth/mfa/verify` (TOTP or recovery code) swaps it for the session cookie. The service checks the
    `esim_mfa` cookie against `auth_challenges` itself (single use, 5 minutes), so no separate `MfaCookieGuard`
    exists. Rate limit `login`, keyed per IP + 2FA-step cookie.
  - TOTP secrets are AES-256-GCM encrypted with `MFA_ENC_KEYS`. Recovery codes are issued at enrolment
    (D61), stored as SHA-256 and used once.
- **Passkeys** come in a later phase, before go-live (D60). A passkey login replaces password + 2FA (D59;
  discoverable credential, §14.4). Every account keeps a password for recovery.

### 5.2 RBA: `RolesGuard`
`@Roles('admin')`, `@Roles('admin', 'staff')`. Used for role-only actions: username change, END_OF_LIFE,
package changes (D3), revenue, credit notes, top-up approval.

### 5.3 ABA at feature level: `PermissionsGuard`
- `@RequirePermission('esims', 'manage')`, or with an array for "any of", e.g.
  `@RequirePermission(['assistants', 'team'], 'view')`.
- `EffectivePermissionsService.forUser(user)` computes **tenant envelope ∩ role envelope ∩ grants** (D23):
  - envelopes from the platform DB;
  - grants from the tenant DB (admins and resellers have implicit full grants).

  It's never stored. **Cache (D55):** the result may be cached in memory per user, keyed by the user's role,
  staff role and reseller plus four versions:
  - `users.permissions_version` (role, staff role, toggles);
  - `tenant.grants_version` (staff-role grants);
  - platform `tenants.features_version`;
  - `platform_meta.role_envelopes_version`.

  Every change bumps the right version in the same transaction, and a request whose versions differ from
  the cached ones recomputes. The user and tenant versions come with the per-request user load; the two
  platform versions are one small indexed read. Maximum TTL 60 s as a backstop. Full rules:
  [permissions.md](permissions.md).

### 5.4 ABA at data level: `ScopeService` in repositories
`ScopeService.forUser(user)` builds the immutable `Scope`:

```ts
type Scope =
  | { kind: 'tenant';   tenantId: number; userId: number; role: 'admin' | 'staff' }
  | { kind: 'reseller'; tenantId: number; userId: number; role: 'reseller' | 'assistant'; resellerId: number }
  | { kind: 'system';   tenantId: number; job: string };   // jobs and webhooks, never from HTTP users
```

`ScopeService` is a plain singleton, not request-scoped. Services build the scope from `@CurrentUser()` and
pass it to every repository method:
- `where(scope)` gives the Prisma `where` fragment: `{ tenantId }`, or `{ tenantId, resellerId }` for reseller
  kind. Child tables use their denormalised `resellerId`, or go through the parent relation.
- Rows outside the scope are never found -> **404**, never 403.
- `scope.tenantId` also picks the **database**: repositories get their client from `TenantDb.client(scope)`
  (§14.3). `forUser` throws for a platform principal, so a platform token can never reach a tenant
  repository.

### 5.5 Resource policies (inside services)
Rules that need the loaded resource live in `*.policy.ts`. The full list is in
[permissions.md §6](permissions.md#6-resource-policies-abac). Examples:
- `esimPolicy.canSetStatus`: admin, and the current status isn't END_OF_LIFE (D29).
- `esimPolicy.canChangePackage`: tenant kind only (D3).
- `orderPolicy.canResolve`: admin, and status `needs_check`.
- `invoicePolicy.canEdit`: draft only (D12).

A denial throws 403 with a reason code, or 409 for state conflicts. This is "validation beyond DTOs" in the
spec's service layer. Guards never load resources.

### 5.6 Audit: `AuditLogInterceptor` + `AuditService`
The spec requires every create/update/delete and every Yesim write in `audit_logs`, with **before/after
JSON**. An interceptor alone can't see the "before" state or join the business transaction, so the work is
split:
1. **`AuditLogInterceptor`** (global) opens an `AsyncLocalStorage` audit context per request: actor ID, role,
   tenant, IP, user agent, request ID. After a successful `POST/PUT/PATCH/DELETE`, it checks that at least one
   audit entry was recorded. In development and test, a missing entry is a failing assertion; in production
   it's a warning log. That way a forgotten audit call is caught by tests.
2. **`AuditService.record({ action, entityType, entityId, before, after }, tx)`** is called by services inside
   the same transaction as the change. Actor, IP and request ID come from the context automatically. Values
   are masked (no hashes, secrets, PIN/PUK, activation codes).
3. Jobs and webhooks set a system context (`actorType: 'job' | 'webhook'`). `YesimClient` records an audit
   entry for every **write** command (alongside its `yesim_api_logs` row).
4. Tenant actions are audited in **that tenant's** `audit_logs`. Platform actions (provisioning, tenant status,
   supplier configs, credential rotation, platform users) go to `platform_audit_logs` in the platform DB
   through `PlatformAuditService`.

`RequestLoggingInterceptor` logs method, path, status, duration and request ID. It never logs bodies or
cookies.

### 5.7 Idempotency: `@Idempotent()` + `IdempotencyInterceptor`
On `POST /orders/esim` and `POST /esims/:id/plans` (add plan):
1. **Before the handler:** require `Idempotency-Key`, hash endpoint + canonical body, and claim the
   `idempotency_keys` row:
   - replay the original result (order's current state + original status);
   - 422 `IDEMPOTENCY_KEY_REUSED` for a different body;
   - 409 `IDEMPOTENCY_IN_PROGRESS` while the first request is running.
2. **After the handler:** bind the order and status, or release the key if the request failed before any
   side effect (D13, A19).

### 5.8 Errors
- `common/utils/errors.ts`: `AppError(code, httpStatus, message, details?)` and subclasses —
  `ValidationError` 400, `AuthError` 401, `ForbiddenError` 403, `NotFoundError` 404, `ConflictError` 409,
  `UnprocessableError` 422, `LimitError` 429, `SupplierError` 502, `ServiceUnavailableError` 503.
- `AppExceptionFilter` maps these, Nest `HttpException`s (incl. ValidationPipe output) and unknown errors (500,
  logged with request ID) to one JSON shape.
- Repositories translate Prisma `P2002` (unique violation) -> 409 and `P2025` (not found) -> 404, so Prisma
  error types never leave a repository.

## 6. Yesim integration

### 6.1 `YesimClient.call(command, payload, ctx)`

`ctx = { tenantId, userId?, orderId?, jobRunId? }` is used for logging.

1. **Classify**: `READ_COMMANDS` is an explicit list. A command is a write if it matches
   `^(affect|modify|delete|clean|create|move|change|set|send|push|reset|hlrSet)` **or is not in the read list**
   (fail closed).
2. **Write switch**: a write is blocked unless **both** the global `YESIM_ALLOW_WRITES=true` (env, the master
   switch) **and** the tenant connection's `allowWrites` are on. It throws `YesimWritesDisabledError`, is logged with
   outcome `blocked`, and nothing is sent.
3. **Path**: `YESIM_V2_PATH` for `listSubscriberPrepaidPackages` and `moveSubscriberRangeToAccount`.
   `YESIM_PATH` for everything else. A per-command override map lives in `src/config/yesim.config.ts` (the docs say the
   statistics commands must use `/ocs-custo/as/v1`).
4. **Throttle**: an in-process limiter per tenant client, i.e. per Yesim account (`YESIM_MAX_CONCURRENCY`,
   default 2; `YESIM_MIN_INTERVAL_MS`, default 250). It is shared by that tenant's API requests and jobs. If we ever run several Node processes, each has its own limiter.
   That's acceptable in v1 and noted in open questions.
5. **Send**: decrypt the tenant's token (D44: AES-256-GCM, `SUPPLIER_TOKEN_ENC_KEYS`; only here, per call,
   never kept or logged), then `POST {baseUrl}{path}?token=...`, JSON body `{ [command]: payload }` (payload may be a plain
   number), with an `AbortController` timeout (`YESIM_TIMEOUT_MS`, default 30000).
6. **Map the outcome.** `status.code === 0` returns `json[responseKey]`. responseKey defaults to the command
   name. Exceptions are mapped in config: `getCustomerTariff` -> `listTariffRule`, `getSubscriberLocation`
   -> `subscriberLocation`, `modifyPPT*` -> `modifyPrepaidPackageTemplate`. Anything else depends on the
   command class. The code lists live in `src/suppliers/yesim/errors.ts`:

   | Situation | Sale commands (`affectPackageToSubscriber`) | Other writes | Reads |
   |---|---|---|---|
   | Code in `SALE_DEFINITE_FAILURE_CODES` = 1, 2, 6, 8, 9, 10, 11, 12, 14, 17, 100 | `YesimError` (definite: release the hold) | `YesimError` | `YesimError` |
   | Code 18 TIMEOUT | `YesimUnknownOutcomeError` | `YesimUnknownOutcomeError` | `YesimError` retryable |
   | Any other non-zero code (3, 4, 5, 7, 13, 15, 16, unrecognised...) | `YesimUnknownOutcomeError` | `YesimError` | `YesimError` |
   | Network error in `SALE_DEFINITE_NETWORK_ERRORS`: request could not have reached Yesim | `YesimError` (definite: release the hold) | `YesimError` | `YesimError` retryable |
   | Any other network error (timeout after sending, ECONNRESET, socket hang up, unknown), non-JSON or 5xx body | `YesimUnknownOutcomeError` | `YesimUnknownOutcomeError` for timeout/abort/reset, `YesimError` otherwise | `YesimError` retryable |

   Sale commands work from two **allow-lists** that sit side by side in `suppliers/yesim/errors.ts` (decisions
   D2, D8). Anything on neither list is unknown:
   - `SALE_DEFINITE_FAILURE_CODES`: Yesim status codes 1, 2, 6, 8, 9, 10, 11, 12, 14, 17, 100.
   - `SALE_DEFINITE_NETWORK_ERRORS`:
     - DNS/connect: `ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN`, `UND_ERR_CONNECT_TIMEOUT` (D16).
     - TLS certificate-verification errors. These are raised only during the handshake, so always before any
       request bytes are written: `CERT_HAS_EXPIRED`, `CERT_NOT_YET_VALID`, `DEPTH_ZERO_SELF_SIGNED_CERT`,
       `SELF_SIGNED_CERT_IN_CHAIN`, `UNABLE_TO_VERIFY_LEAF_SIGNATURE`, `UNABLE_TO_GET_ISSUER_CERT_LOCALLY`,
       `ERR_TLS_CERT_ALTNAME_INVALID`.

   The code is read from `err.cause.code`, which is where Node's `fetch` (undici) puts the socket/TLS error.
   Every listed code can only occur before the request is sent (DNS lookup, TCP connect, certificate check),
   so no "was the body sent?" tracking is needed. Generic `ERR_SSL_*` errors are **not** on the list, because
   they can also occur mid-stream.

   Two timeouts work together:
   - undici's connect timeout (`YESIM_CONNECT_TIMEOUT_MS`, default 10000, shorter than the overall timeout)
     raises `UND_ERR_CONNECT_TIMEOUT` when the connection was never established. That's definite.
   - Our overall `AbortController` timeout (`YESIM_TIMEOUT_MS`) is always unknown.
   Code 100 is `retryable:true` for jobs. The API never retries a sale by itself.
7. **Log** to `yesim_api_logs`: account label, command, is_write, sanitised request, Yesim status code, HTTP status, outcome,
   duration, error message, ctx IDs. Sanitising removes the token (never in the body anyway) and masks
   `activationCode`, `urlQrCode`, `pin1`, `pin2`, `puk1`, `puk2`, `smdpServer`+code pairs, and `text` of SMS.
   The full sale response is saved on the `orders` row instead (see 6.3).

`fetch` is injected through the `YESIM_FETCH` provider token. Under `NODE_ENV=test` the default provider
throws, so a test that forgets to override it can't reach Yesim.

### 6.2 Supplier layer

`src/suppliers/` exports `SupplierRegistry.forTenant(tenantId): Supplier`, where `Supplier` is the interface
in `supplier.interface.ts`. `suppliers/yesim/` provides `YesimSupplier implements Supplier`.
- Each tenant's supplier is built from **its own** `tenant_supplier_connections` row (platform DB): account
  label, URLs, Yesim account and reseller IDs, sale guards, selection mode, and the **encrypted token**
  (D44). The cached supplier holds only the ciphertext; `YesimClient` decrypts per request or job. A missing or
  undecryptable token makes that tenant's supplier unavailable (503); it never falls back to another token.
- Built clients are cached per tenant and rebuilt when the config changes.
- **In this document, `YESIM_ACCOUNT_ID`, `YESIM_RESELLER_ID`, `YESIM_ACCOUNT_LABEL` and `SALE_ESIM_SELECTION`
  mean the current tenant's configured values.** `YESIM_ALLOW_WRITES`, `YESIM_DAILY_SALE_LIMIT` and
  `YESIM_MAX_TOTAL_SALES` are global env ceilings; the effective value is the stricter of env and tenant row.

Services and jobs never change, because they depend on the `Supplier` interface, never on `YesimClient`.

The supplier returns **normalised** objects. Data is in bytes, dates are JS `Date` in UTC, and field names are
ours (`subscriberId`, `esimId`, `packageId`, `dataLimitBytes`, `dataUsedBytes`, `activatedAt`, `expiresAt`...).
Yesim's lowercase field soup (`pckdatabyte`, `tsactivationutc`) stops at `yesim.mapper.ts`, used only by `YesimSupplier`.

`listSubscriber` field names (`imsiPrefix` vs `imsi`) come from one map in `yesim.config.ts`
(`YESIM_LIST_SUBSCRIBER_FIELD_STYLE=prefix|plain`). `getProviderStatus(esim)` always sends
`esims.yesim_esim_id`, never the subscriber ID.

### 6.3 Assigning a plan: `OrdersService.sellNewEsim` / `OrdersService.addPlan`

One flow for a **new eSIM** (`POST /orders/esim`) and **add plan** (`POST /esims/:id/plans`, D26). Money
follows [billing.md](billing.md) (D24): a **hold**, never a debit, and never a refund.
`SALE_ESIM_SELECTION=account|pool` (per tenant, default `account`) decides how a new eSIM is chosen (D1). Only
switch to `pool` after `affectPackageToSubscriber` with the subscriberId of a Free eSIM has passed on the
**Yesim live test account** (D10).

```
POST /api/v1/orders/esim | /api/v1/esims/:id/plans     Idempotency-Key: <uuid>
 1. (JwtAuthGuard -> PermissionsGuard sell_esim:manage; ValidationPipe; IdempotencyInterceptor = step 2;
     OrdersService builds the Scope via ScopeService)
    pre-checks, no side effects:
      plan active; zone has no unpriced network, else 409 ZONE_HAS_UNPRICED_NETWORKS (D75, billing §4)
      activation option valid (now | first_use | date; D27)
      add plan: eSIM in scope (404 otherwise), not END_OF_LIFE
      supplier.canWrite('affectPackageToSubscriber') else 503 YESIM_WRITES_DISABLED (nothing held)
      new eSIM: quick (unlocked) total-cap check -> 503 SALE_CAP_REACHED early
 2. idempotency (D13): same key + same body -> original result; different body -> 422; running -> 409.
      A failure before any side effect (400/409/429/503) releases the key.
      Low balance is NOT a failure: the plan waits for funds (billing §5, D46).
      Outstanding amount on the wallet -> 409 OUTSTANDING_BALANCE (D47). Pre-check, no side effects.
 3. TX1 = tenantDb.runInTx(scope, ...), short, with timeout (section 7). Every change is ONE conditional
    update (D42); statement order: sale cap -> daily counter -> wallet -> pool row:
      new eSIM only (D18): saleCap.updateMany({ yesimAccountId, usedCount < cap }, +1) count 0 -> 503 SALE_CAP_REACHED
      if Yesim is called now: salesDailyCounter.updateMany({ tenantId, day, attempts < limit }, +1) count 0 -> 429
      hold amount = plan.holdAmountOverride ?? ceil_to_cent(plan.dataBytes / 1,048,576
                    x max over the zone's networks of the buyer's price per MB)        (D45, D72)
      wallet.updateMany({ id, availableAmount >= amount }, available -= amount, reserved += amount)
        count 1 -> wallet_holds 'active', order.package_should_be_active = true
        count 0 -> wallet_holds 'waiting' (queued_at = now), and:
                   add plan  -> order 'awaiting_funds', audit, COMMIT, 202 { funding: 'waiting' }.
                                NOTHING is sent to Yesim; the funding queue sends it later (D46)
                   new eSIM  -> activation must be 'first_use', else rollback + 409 ACTIVATION_REQUIRES_FUNDS;
                                package_should_be_active = false (assign, then block, D46)
      pool mode, new eSIM only: SELECT ... FROM esim_pool ... FOR UPDATE SKIP LOCKED (A34), then
        esimPool.updateMany({ id, status: 'available' } -> 'reserved'); none -> rollback, 409 POOL_EMPTY
      insert orders(status 'pending', type new_esim|add_plan, activation_mode/start, retail_amount?, key, hash);
      audit 'order.create'
    COMMIT
 4. supplier.sellEsim(...) / supplier.addPlan(...)   <- no transaction open
      new eSIM, account: affectPackageToSubscriber { packageTemplateId, accountForSubs, <activation> }
      new eSIM, pool:    affectPackageToSubscriber { packageTemplateId, subscriber: { subscriberId }, <activation> }
      add plan:          affectPackageToSubscriber { packageTemplateId, subscriber: { subscriberId }, <activation> }
      <activation>: now -> validityPeriod: periodDays ; first_use -> none ; date -> activePeriod { start, end }
 5a. success -> FIRST store the raw response on orders.supplier_response, then TX2: esims (new eSIM) +
     esim_packages, order 'completed', pool row 'sold', audit.
     Hold waiting (unfunded new eSIM only) -> PackageStateEnforcer blocks the package at once
     (modifySubscriberPrepaidPackageStatus active=false), retried by fundingQueue (billing §7.3).
     Alert 'plan_waiting_funds'.
     Response 201: order + funding ('active' | 'waiting') + iccid, activationCode, smdpServer, lpa, qr data URL.
 5b. definite failure (D2, D8) -> TX2: order 'failed'; hold 'released' (one conditional update:
     reserved -= amount, available += amount) or 'cancelled' (waiting); sale cap -1 (new eSIM); audit. Nothing was charged, so there is nothing to refund.
     Pool row: codes 6, 11, 12, 14, 17 -> 'quarantined' (A8), otherwise back to 'available'. 502.
 5c. unknown outcome -> order 'needs_check', alert 'order_needs_check'. Hold untouched, no retry.
     Pool row stays 'reserved'. 202 { order: { status: 'needs_check' } }.
```

**Who pays:**
- **Reseller sale:** the reseller's wallet. Usage is charged per network at the reseller's own price (Yesim
  €/MB × (1 + markup) × (1 − discount), D78), rated at charge time.
- **Direct sale** (admin/staff, `channel = 'direct'`): the tenant **house wallet** at our Yesim cost per MB.
  Same rules; it **can't go negative** (D24 supersedes D4). The customer pays outside the platform; the admin
  may record `retailAmount` on the order (D52). Falling below `house_wallet_low_balance_threshold`
  raises `house_wallet_low`.

**Other rules:**
- The total cap is a **counter changed only by conditional updates** (D42): +1 when a new-eSIM order is
  created, −1 when it fails. `billingVerify` recounts it from orders nightly. A Yesim account belongs to
  exactly one tenant, so the per-account cap holds.
- A `pending` order older than `ORDER_PENDING_STALE_MIN` (default 5) means the process died around step 4.
  `reconcileOrders` treats it as `needs_check`.
- The daily counter counts **attempts** (Yesim calls), not successes. Nothing decrements it.
- Holds are unique per order (`wallet_holds.order_id`), so one order can never reserve twice.

### 6.3.1 After assignment

Funding queue, block/unblock enforcer, usage metering every 15 minutes, daily posting and plan-end release:
[billing.md §7–§11](billing.md#7-funding-queue).

### 6.4 Reconciling `needs_check`: `ReconcileService`

`reconcileOrders` handles `needs_check` orders, plus stale `pending` orders, that are at least
`RECONCILE_MIN_AGE_MIN` (default 2) old, so Yesim has time to settle. It only **reads** from Yesim, never
writes. Matching uses the package's **assignment time** (`tsassigned`), not activation time. A package sold
with activation-at-first-use has no activation time until the customer first uses data (D6).

The **order window** is
`[order.created_at − RECONCILE_CLOCK_SKEW_MIN, order.created_at + RECONCILE_MATCH_WINDOW_MIN]`. The defaults
are 5 and 30 minutes. The skew margin absorbs clock differences between our servers and Yesim.

A package **matches** an order when all four hold (D7). The same definition is used in A, B and C:
1. It is on the order's eSIM (the candidate's, in B).
2. Its `templateId` is the order's `yesim_template_id`.
3. Its `tsassigned` is inside the order window.
4. Its `yesim_package_id` is not linked to another order (not in `esim_packages`, not on another order's
   `yesim_package_id`).

**A. Subscriber known: add plan and `pool` sales.** Fully automatic.
1. Call V2 `listSubscriberPrepaidPackages` for the subscriber.
2. Collect the packages that match the order.
3. Decide:
   - **Exactly one match:** complete. For a pool sale, `getSingleSubscriber` also fetches the ICCID,
     activation code and eSIM ID for the `esims` row.
   - **Several matches:** manual (alert).
   - **No match before `RECONCILE_GIVE_UP_MIN`** (default 60): try again next run.
   - **No match after it:** fail the order and **release its hold**, reason `not_found_at_supplier`. Yesim's
     own package list is the evidence that nothing was assigned. In this order:
     1. **Re-query Yesim right now** (a fresh V2 call, not the result from step 1 or an earlier run).
     2. A match now: complete instead. Still none: TX (hold released or cancelled, order `failed`, audit).
     3. For a pool sale, the reserved eSIM then goes back to `available` if `getSingleSubscriber` still says
        FREE, otherwise to `quarantined`.

**B. `account` sales: auto-match.**
1. Once per run, if any such orders are waiting: `listSubscriber { accountId }` (the tenant's account).
2. **Candidates** = subscribers whose `sim.status` is AFFECTED and whose subscriberId is not in our `esims`.
   More than `RECONCILE_MAX_CANDIDATES` (default 200, e.g. many eSIMs sold outside the platform): skip
   auto-match this run. All orders go to manual, with a warning.
3. For each candidate, V2 `listSubscriberPrepaidPackages`. Keep packages with `tsassigned` ≥ the earliest
   waiting order's window start.
4. For each order, its matches = candidate packages that match it (definition above).
5. **Auto-resolve only when** the order has exactly one match **and** that candidate matches no other waiting
   order. That completes it (with `getSingleSubscriber` for the eSIM details).
6. Zero or several matches: the order stays `needs_check` and the alert is updated to "needs admin". Its
   details list the candidate ICCIDs seen, to help the admin.
7. Account mode **never fails an order automatically**. Yesim may simply not have caught up yet, and we can't prove a negative
   without knowing which eSIM was chosen.

**C. Manual resolution** (`POST /orders/:id/resolve`, admin):
- `{ outcome: 'completed', iccid }`: verified first. `getSingleSubscriber` must show an AFFECTED eSIM in
  `YESIM_ACCOUNT_ID` that is not in our `esims`. Its V2 package list must contain a package that matches the
  order. Otherwise 409 with the reason.
- `{ outcome: 'failed', note }`: fails the order and releases its hold (nothing to refund).
  - **Subscriber-known orders:** allowed only if a V2 read made at that moment shows no matching package.
  - **Account orders:** the admin's statement plus note is the evidence, and it's audited.

Each resolution records `resolved_by_user_id`, `resolution_note` and an audit row
`order.resolve.completed|failed`.

### 6.5 Yesim accounts and live testing

Each tenant uses **one Yesim account at a time**, set by its `tenant_supplier_connections` row (URLs, account
and reseller IDs, label, encrypted token; D44). For tenant 1 the row is written from the `YESIM_*` env
by `npm run tenant:supplier -- --tenant 1 --from-env`; switching between the two accounts below means
re-running that with the other env and restarting. Two accounts exist:

| | `YESIM_ACCOUNT_LABEL=live-test` | `YESIM_ACCOUNT_LABEL=production` |
|---|---|---|
| What | Real Yesim account, separate from production. 25 real eSIMs. No rate limit. Packages may cost money | Our company account |
| `YESIM_ALLOW_WRITES` (env) + `allowWrites` (row) | `false` except during a planned live test session | `true` only after go-live sign-off |
| `YESIM_DAILY_SALE_LIMIT` | `3` | sized to real volume |
| `YESIM_MAX_TOTAL_SALES` | `15` (25 eSIMs minus the 10-eSIM reserve) | `unlimited` |

Rules:
- The label appears in every `yesim_api_logs` row, in job runs, on `GET /yesim/connection`, and in script
  output, so nobody confuses the two.
- If the label is missing, startup prints a warning and the connection page shows "unlabelled".
- **No automated test touches either account.** The client's default `fetch` throws under `NODE_ENV=test`.
- `GET /yesim/connection` shows the sale cap (used / max) and today's sale attempts (used / limit), so the
  remaining eSIM budget is always visible.
- Live testing is manual, per [live-test-plan.md](live-test-plan.md).

**`scripts/yesim-smoke.js`** is the first thing run when credentials arrive. It:
- sends only `getResellerInfo`, `listResellerAccount`, `esimStatusPerAccount`, `listPrepaidPackageTemplate`,
  `listDetailedLocationZone` and `listSubscriber {accountId}`;
- prints a summary: reseller and balance, configured account found, Free/Affected counts, the five smallest
  templates, zones, subscribers by sim status;
- refuses any other command (frozen allow-list plus the write-prefix regex), refuses `NODE_ENV=test`, and never
  prints the token, activation codes or PIN/PUK.

Today it's a standalone Node script with its own minimal `fetch`, because `YesimClient` doesn't exist yet.
In Phase 2 it becomes `scripts/yesim-smoke.ts`: a Nest standalone application context
(`NestFactory.createApplicationContext`) that calls `YesimClient` in read-only mode. Calls then get logged,
and "only YesimClient calls Yesim" holds again. See section 13.


## 7. Transactions and locking with Prisma

**The rule (D42):** every balance and counter change is a **single conditional update** inside the
transaction, never read-then-write:

```ts
const { count } = await tx.wallet.updateMany({
  where: { id: walletId, tenantId, availableAmount: { gte: amount } },
  data:  { availableAmount: { decrement: amount }, reservedAmount: { increment: amount } },
});
if (count !== 1) { /* not enough: the plan waits (billing §5) */ }
```

`updateMany` with `increment`/`decrement` is one `UPDATE ... SET x = x ± ? WHERE ...`. It reads nothing
first, so two parallel requests can't both pass. `wallets.available_amount` (= balance − reserved, kept by a
CHECK) exists so the condition is a plain column comparison. Inside the interactive transaction the updated
row stays locked until commit.

```ts
await this.tenantDb.runInTx(scope, async (tx) => { ... }, { timeout: 5000, maxWait: 2000 });
// = tenantDb.client(scope).$transaction(fn, { timeout, maxWait, isolationLevel: 'ReadCommitted' })
```

| Need | How (one statement each) | Raw SQL? |
|---|---|---|
| Reserve a hold | `wallet.updateMany({ availableAmount >= x }, available −x, reserved +x)` | no |
| Release / settle a hold | `wallet.updateMany({ reservedAmount >= r }, reserved −r, available +r)` | no |
| Post usage within a hold | `wallet.updateMany({ reservedAmount >= x }, balance −x, reserved −x)` | no |
| Overshoot / negative adjustment | `wallet.updateMany({ availableAmount >= y }, balance −y, available −y)` | no |
| Credit (top-up, deposit) | `wallet.update(balance +x, available +x)` (an increment can't go negative) | no |
| Recover outstanding (D47) | `wallet.updateMany({ outstandingAmount >= o, availableAmount >= o }, balance/available/outstanding −o)` | no |
| Total sale cap (D18) | `saleCap.updateMany({ usedCount < cap }, +1)`; −1 on failure | no |
| Daily sale limit | `salesDailyCounter.updateMany({ attempts < limit }, +1)` (row created on first use of the day) | no |
| Claim a state (top-up pending, draft document, waiting hold, accruing charge) | `updateMany({ id, status: '<expected>' }, ...)`, count must be 1, else 409 / skip | no |
| Gap-free document number | `documentSequence.updateMany(... increment)`, creating the row on first use (P2002 = a parallel first use won: increment again). A rollback undoes it. Not `upsert`: on MySQL it isn't atomic for a missing row (verified, schema-tenant.md §3.3) | no |
| Reserve a pool eSIM (pool mode only) | `$queryRaw`: `SELECT id ... FOR UPDATE SKIP LOCKED`, then a conditional `updateMany` to `reserved` | **yes**: Prisma has no `SKIP LOCKED` (A34) |
| Dashboard / report aggregations | `$queryRaw` with `GROUP BY DATE_FORMAT(...)`, top-N, joins | **yes** (spec's own example) |

The raw wallet `SELECT ... FOR UPDATE` from earlier designs is **not used** (D42).

**Statement order** (deadlock prevention), always:
- Sale: sale cap -> daily counter -> wallet -> pool row.
- Wallet top-up approval: top-up row -> wallet -> holds.
- Funding, posting, settlement: wallet -> hold -> usage charge.
- Usage accrual: usage charge row -> hold (never the wallet).
- Document issue: draft document -> sequence row.

**Verified first (D43):** Phase 1 begins on MySQL 8.0 in Docker by running every migration, trigger and raw
query, and an integration test with many parallel holds, charges, releases and credits on **one** wallet,
checking every invariant afterwards.

Rules:
- **No Yesim call inside a transaction.** The supplier never receives a `tx`.
- Every tenant repository method accepts an optional `tx: Tx` and uses `tx ?? this.tenantDb.client(scope)`.
- **A transaction never spans two databases.** Flows that touch the platform DB and a tenant DB (creating a
  user, changing a username) use reserve -> commit -> confirm with a repair job (§14.4), never a shared
  transaction.
- **Never read a value, compute, and write it back** for balances or counters (D42).
- Raw SQL only in repositories, only as tagged templates (`$queryRaw`: `...`, always parameterised).
  `$queryRawUnsafe` is banned by lint.
- In raw SQL use `UTC_TIMESTAMP(3)`, never `NOW()`. Raw `UPDATE`s must set `updated_at` themselves (Prisma's
  `@updatedAt` is client-side).
- **Migrations** also contain hand-written SQL (CHECK constraints, append-only/immutability triggers, wallet
  back-fill). That's schema DDL, not runtime queries; see [schema-tenant.md §3](schema-tenant.md#raw-sql) and [schema-platform.md §3](schema-platform.md#raw-sql).

## 8. Jobs (`src/jobs/`, `@nestjs/schedule`)

- **One class per job:** `CatalogSyncJob`, `InventorySyncJob`, `UsageSyncJob`, `PackageSyncJob`,
  `ReconcileOrdersJob` (spec list), plus `PoolSyncJob` (pool mode, D1) and `HousekeepingJob` (expired
  idempotency keys, resets and old logs, D13), and the billing jobs `UsageMeterJob`, `UsagePostingJob`,
  `FundingQueueJob`, `BillingVerifyJob` (D24, D25). Each has `run(ctx: JobContext)` and holds no business logic: it
  calls the owning module's service (`ReconcileService`, `UsageService`...).
- **Scheduling:** `JobScheduler` registers each cron expression from `jobs.config.ts` through
  `SchedulerRegistry`, so expressions are configurable. `ScheduleModule.forRoot()` is imported **only when
  `RUN_JOBS=true`**, so only one app instance runs cron.
- **Tenant by tenant** (§14.7): the cron handler calls `TenantJobRunner.forEachTenant(job, fn)`, which runs the
  job once per active tenant, each on **that tenant's own connection and supplier settings**. A failure in one
  tenant is recorded in its own `job_runs` and doesn't stop the others.
- **`JobRunnerService.run(jobName, tenantId, trigger, fn)`** wraps every per-tenant run. `job_locks` and
  `job_runs` live in that tenant's database:
  1. **Lock** (a lease row in `job_locks`, plain Prisma):
     - `jobLock.create(...)` on first use. A unique violation means the row exists.
     - Otherwise `jobLock.updateMany({ where: { lockKey, lockedUntil: { lt: now } }, data: { ownerId, lockedUntil: now + lease } })`.
       `count === 1` means we own it. `0` means another run holds it, so this run is recorded as `skipped`.
     - A heartbeat extends `lockedUntil` every `JOB_LOCK_HEARTBEAT_S` (default 30 s, lease 120 s):
       `updateMany({ where: { lockKey, ownerId } })`.
     - On finish: `deleteMany({ where: { lockKey, ownerId } })`.
     - If the process crashes, the lease simply expires.
     - *Why not MySQL `GET_LOCK`:* it's bound to one DB session, and Prisma's pool can't pin one connection
       for a whole job.
  2. Insert `job_runs(status='running')`. On finish, set `succeeded | failed | partial`, `stats` and `cursor`.
- **Manual runs:** `npm run job -- <name> --tenant 1 | --all-tenants [--from --to]` runs `scripts/run-job.ts`. That's a Nest
  standalone application context (`NestFactory.createApplicationContext`) using the same `JobRunnerService`:
  no HTTP server, no cron.
- Jobs use a **system scope** (`ScopeService.system(tenantId, reason)`, D41): an explicit bypass with a
  reason, logged once per job run (job, tenant, run ID). Repositories stay tenant-filtered for jobs too.

### 8.1 Job list

| Job | Default schedule (UTC) | Yesim | Writes |
|---|---|---|---|
| catalogSync | `0 2 * * *` | listPrepaidPackageTemplate {}, listDetailedLocationZone(YESIM_RESELLER_ID) | plans (Yesim-owned columns only), zones, countries, operators, zone_operators |
| inventorySync | `0 * * * *` | esimStatusPerAccount {accountId} | inventory_snapshots, low-stock alert |
| **usageMeter** (D25) | `*/15 * * * *` | listSubscriberPrepaidPackages (V2) per eSIM with an active or waiting hold | esim_packages used/state; usage_charges accrued; plan ends -> settle (billing §8, §11) |
| **usageRating** (D78, D83) | `0 1 * * *` | none | re-prices every estimated day whose per-network report has arrived (usage_daily_country, per-operator); usage_charge_lines; unpriced -> review (D75); hold exhaustion (D73); `usage_rating_late` alert after 2 days; finalises at the zone maximum after `usage_rating_finalise_days` (7) (billing §8.2) |
| **priceListSync** (D85) | `10 2 * * *` + on demand | listResellerTariff {resellerId}, listTariffRule (read) | price_syncs, price_sync_rows; next price_list_versions only when prices changed; `price_list_changed` / `zone_unpriced_networks` alerts (billing §12) |
| **usagePosting** (D25) | `30 1 * * *` | none | wallet_ledger `usage_charge` rows for `rated` charges (one per hold per day), wallets, wallet_holds (billing §9) |
| **fundingQueue** (D24, D50) | `*/5 * * * *` | affectPackageToSubscriber (W) for funded add plans; modifySubscriberPrepaidPackageStatus (W) via the enforcer | wallet_holds waiting -> active (oldest first, skip ahead); package block/unblock retries (billing §7) |
| **waitingPlanExpiry** (D53) | `0 2 * * *` | deleteSubscriberPackage (W) for never-used blocked new-eSIM plans | orders/holds -> cancelled after `WAITING_PLAN_CANCEL_DAYS`; admin notification (billing §10) |
| **supplierBalanceSnapshot** (D64) | `0 6 * * *` | getResellerInfo (read) | supplier_balance_snapshots (live vs implied Yesim balance); `yesim_balance_mismatch` alert above the tolerance (billing §18.3) |
| **billingVerify** (D24) | `15 1 * * *` | none | alerts only: balance/reserved/available/outstanding vs ledger and holds; sale cap vs orders |
| usageSync | `20 0 * * *` | subscriberUsageOverPeriod per eSIM, max 7-day windows | usage_daily, usage_daily_country **with per-network quantities** (input to usageRating, D78) |
| packageSync | `15 */4 * * *` | listSubscriberPrepaidPackages (V2) per eSIM **not** covered by usageMeter | esim_packages used/limit/dates/active, supplier_cost |
| reconcileOrders | `*/10 * * * *` | V2 packages, getSingleSubscriber, listSubscriber {accountId} (account-mode auto-match). Reads only | orders, esims, esim_packages, esim_pool, wallet_holds (release), alerts |
| poolSync (pool mode only) | `0 1 * * *` + on demand | listSubscriber {accountId} | esim_pool |
| housekeeping (D40) | `30 0 * * *` | none | **temporary data only:** expired idempotency_keys, used/expired password_resets, yesim_api_logs older than `YESIM_LOG_RETENTION_DAYS` (90). **Never** ledger, holds, usage charges, audit logs, orders, documents or webhook_events |
| directoryReconcile (platform) | `*/10 * * * *` + daily full pass `45 0 * * *` | none | login_identifiers (§14.4); platform_job_runs |
| platformHousekeeping (platform, D40) | `40 0 * * *` | none | used/expired platform_password_resets and auth_challenges (2FA and passkey challenges); nothing else |

All jobs above the two platform rows run per tenant (§14.7).

**poolSync** runs only when `SALE_ESIM_SELECTION=pool`. Besides the daily run, the sell flow queues it when
`available` drops below `POOL_LOW_THRESHOLD` (default 20) or a sale hits `POOL_EMPTY`. The lock stops these
from piling up. One `listSubscriber` call returns the whole account (no paging, see Y5). Then:
- **New FREE subscriber** not in `esim_pool` or `esims`: insert as `available`.
- **`available` row that Yesim no longer reports FREE:** becomes `gone` (sold or changed outside our
  platform).
- **`reserved`, `sold` and `quarantined` rows:** never touched.

Rows are matched by `yesim_subscriber_id`. PIN/PUK in the response are dropped before anything is stored
(they're read live when a user asks for them, D28).

**catalogSync** never overwrites our prices. A template seen for the first time becomes a plan with
`status='draft'` (not sellable until an admin sets prices). A template Yesim marks `deleted` becomes
`status='retired'`.

**usageSync** selects eSIMs with a package that is active, not yet activated, or expired within
`USAGE_SYNC_GRACE_DAYS` (default 3). It processes them in `esim_id` order and stores the last finished
`esim_id` in the run's `cursor`. A new run of the same date range resumes after it. Backfill:
`npm run job -- usageSync --from 2026-10-01 --to 2026-10-20` splits into 7-day windows. Upserts are idempotent
(raw `INSERT ... ON DUPLICATE KEY UPDATE` in `UsageRepository`), so re-running is safe. Concurrency and delay come from the client limiter. On code
100 it backs off exponentially (max 5 tries), then marks the run `partial`.

## 9. Security

- **Hosting** (D15) is **deferred** (D89): v1 development runs fully locally (MySQL 8.0 in Docker, backend and
  frontend on `localhost`). Once hosted: frontend `app.<domain>`, API `api.<domain>`. Same site, so
  `SameSite=Strict` works. Open hosting items: [open-questions.md §6](open-questions.md#6-hosting-deferred-d89).
- **Yesim access** (D90): Yesim only accepts whitelisted source IPs. Today that's our **VPN's** IP, so every
  call to Yesim (smoke script, sync jobs, live tests) needs the VPN connected. Connection errors and Yesim
  error 9 (`SRC_IP_NOT_AUTHORISED`) are reported with the hint "check the VPN connection / whitelisted IP".
  Production needs this VPN or its own whitelisted IP.
- **Cookie**: `esim_session`, `httpOnly`, `Secure` (except `NODE_ENV=development`), `SameSite` from
  `COOKIE_SAMESITE` (default `Strict`), `Path=/`, max-age = JWT TTL. `COOKIE_DOMAIN` optional. Set and cleared
  only by `AuthController` (through `res.cookie` with `@Res({ passthrough: true })`).
- **CSRF**: `OriginGuard` rejects `POST/PUT/PATCH/DELETE` whose `Origin` (or `Referer`) is not in
  `CORS_ORIGINS`. Webhooks are exempt through `@Public()` + `@SkipOriginCheck()` (no cookie, URL secret instead).
- **CORS**: `app.enableCors({ origin: CORS_ORIGINS, credentials: true })`, exact list, no wildcard.
- **Rate limits** (`@nestjs/throttler`, named):
  - `login` 5/15 min, tracked per IP + username (custom `getTracker`);
  - `password` 5/15 min per user;
  - `forgot` 5/h per IP;
  - `webhook`: **high**, `WEBHOOK_RATE_LIMIT_PER_MIN` (default 1000) per IP, so Yesim's retries are never
    throttled (D39). Webhooks stay protected by the secret path and the optional IP allow-list;
  - `default` 300/min per IP.

  Storage is in-memory, which is fine for one instance. With several instances, switch to a shared store.
- **Passwords**: bcrypt cost 12, minimum 10 characters. Change and reset bump `token_version`. The seeded admin
  has `must_change_password` (enforced by `JwtAuthGuard`).
- **Reset tokens**: 32 random bytes, stored as SHA-256, valid 30 min, single use.
- **Webhooks**: `/webhooks/yesim/:tenantId/:secret/...`. `WebhookSecretGuard` loads that tenant's
  connection, compares the SHA-256 of the path secret with the stored `webhookSecretHash`
  (`crypto.timingSafeEqual`), and applies the optional **Yesim IP allow-list** `YESIM_WEBHOOK_IPS` (kept, D62).
  Origin check skipped, high rate limit (D39). Unknown tenant, inactive tenant or wrong secret: 404.
  Only after that does it acquire the tenant connection.
- **Sensitive Yesim data (D28)**: PIN1/PUK1/PIN2/PUK2, SM-DP+ address, activation code and LPA string are
  returned to users with `esims:view` on that eSIM, including resellers and assistants.
  - SM-DP+, activation code and LPA are stored on `esims`.
  - PIN/PUK are **not stored**: `GET /esims/:id/credentials` reads them live (`getSingleSubscriber`), and
    **every view is audit-logged** (who, which eSIM; never the values). Never stored (D56).
  - None of these values is ever written to logs, `yesim_api_logs` or audit JSON.
- **Output safety**: presenters whitelist fields. Entities are never returned raw. `BigInt` and `Decimal`
  never reach `JSON.stringify` unconverted; a global JSON replacer is the safety net.
- **Tenant DB credentials** (D22): encrypted at rest (AES-256-GCM, key from env `TENANT_DB_ENC_KEYS`, never in
  the DB), decrypted only in memory by `TenantConnectionManager` and the scripts, never logged or returned.
  Runtime MySQL users have DML rights on their own database only (schema-platform.md §3.2).
- **Yesim tokens** (D44): stored per tenant in `tenant_supplier_connections`, AES-256-GCM encrypted with
  `SUPPLIER_TOKEN_ENC_KEYS` (server environment only). Never returned by any API (write-only field; responses
  show `tokenSet`, `tokenUpdatedAt`), never logged; decrypted only by `YesimClient`, per request or job.
- **Provisioner account**: `MYSQL_PROVISIONER_URL` is read only by the scripts. The API refuses to start if it
  is set in its environment.
- **2FA and passkeys (D32, D59–D61)**:
  - **Phase 1:** TOTP (`otplib`) with one-time **recovery codes** given at enrolment.
  - **Later phase, before go-live:** passkeys (WebAuthn, `@simplewebauthn/server`). A passkey login replaces
    password + 2FA; every account keeps a password for recovery.
  - **Required from go-live** (`MFA_REQUIRED_ENFORCED=true`) for **every account**: admin, staff, reseller,
    assistant and platform_owner (D86). A passkey may replace password + 2FA (D59).
  - **Reset (D61):** another admin can reset a user's 2FA (reason required, audit-logged). If the only admin
    is locked out, the platform owner runs `npm run ops:reset-mfa -- --tenant N --user U --reason "..."`,
    logged in both the tenant audit log and `platform_audit_logs`.
  - Relying party for passkeys: `WEBAUTHN_RP_ID` (the production domain, D15) and `WEBAUTHN_ORIGINS`.
- **IP whitelisting** for **user** access is v2 (D34). The optional allow-list of **Yesim's webhook IPs**
  stays (D62).

## 10. Tenant isolation strategy

Two different boundaries, each with its own layers.

**Between tenants** (D22): physical separation first, code checks second. Details in §14.8.
1. **Separate databases and MySQL users.** Tenant 1's MySQL user has no rights on tenant 2's database, so
   even a bug that sent tenant 1's connection a query naming `esim_t_2` would be refused by MySQL.
2. **The connection comes from the scope.** Only `TenantConnectionManager` creates tenant clients, and
   repositories get theirs from `TenantDb.client(scope)`. `scope.tenantId` comes only from the signed JWT
   (HTTP), the registry (jobs), the URL plus the tenant's own webhook secret (webhooks), or `--tenant` (scripts).
   There is **no default tenant connection**: no tenant URL in env, no injectable tenant client.
3. **Binding check.** When a tenant client is created, the database's one-row `tenant` table must hold that
   tenant's ID, or the client is closed and the tenant is not served.
4. **Tenant-guard extension, bound to the client's tenant** (the A40 safety net, adjusted). Every query on a
   tenant model must carry `tenantId` in `where` (reads, updates, deletes) or `data` (creates, upserts), **and
   it must equal the client's tenant ID**. Throws in every environment.
5. **Foreign key to the singleton `tenant` row.** A row with another tenant's ID can't be inserted.

**Inside a tenant** (resellers and assistants): unchanged.
1. **Scope everywhere.** `Scope` is built only by `ScopeService.forUser(user)` (HTTP) or
   `ScopeService.system(tenantId, job)` (jobs, webhooks). Repository methods require it (a required TypeScript
   parameter) and build `where` from `ScopeService.where(scope)`.
2. **No unscoped lookups.** Repositories use `findFirst({ where: { id, ...scope } })`, never
   `findUnique({ where: { id } })`. Updates and deletes use `updateMany`/`deleteMany` with the scope in `where`,
   and treat `count = 0` as 404.
3. **Raw SQL** must include `tenant_id` (and `reseller_id` for reseller scopes); a static test scans every
   `*.repository.ts` for `$queryRaw` blocks without `tenant_id`.

**Explicit, logged bypass (D41).** Every cross-tenant or system access names itself and is logged:
- `ScopeService.system(tenantId, reason)` for jobs and webhooks: one log line per job run or webhook (reason,
  tenant, job/run ID). It still carries `tenantId`, so the tenant filter (layer 4 above) stays as a second
  layer.
- `PlatformAccess.crossTenant(reason)` for platform-DB reads that span tenants: the login-directory lookup,
  the registry lists used by jobs and the migration runner, and platform-owner endpoints. A structured log
  line per use; platform-owner changes are also in `platform_audit_logs`.
- There is no other way to get an unfiltered client. A lint rule and a test forbid constructing either
  without a reason string.

**Tests** (11): e2e suites with tenants A/B (two real databases) and resellers A1/A2. For **every** resource:
list, get, update and delete across the boundary return empty/404, for reads **and** writes. Plus the
connection-level suite in §11.

Composite foreign keys `(tenant_id, id)` were considered and dropped: with one tenant per database, the
singleton FK gives the same guarantee more simply.

## 11. Testing

As set by BUILD_SPEC section 3, using its "test database" option for repositories:

| Kind | Where | What's real | What's mocked |
|---|---|---|---|
| Unit | `*.spec.ts` next to services, policies, presenters, utils, `YesimClient`, `TenantConnectionManager` | the class | repositories, `Supplier`, `fetch` (via the `YESIM_FETCH` provider), clock, the Prisma client factory |
| Repository | `*.repository.spec.ts` | Prisma + disposable MySQL test DBs | nothing below Prisma |
| E2E | `test/e2e/*.e2e-spec.ts` | the full Nest app via `@nestjs/testing` + supertest, test DBs | `Supplier` (or `YESIM_FETCH`) only |

- **No test ever calls the real Yesim API**, so no test needs the VPN (D90). The default `YESIM_FETCH`
  provider throws under `NODE_ENV=test`. Test fixtures never contain real credentials or account IDs (D91);
  price fixtures come from `docs/reference/PriceList.csv`.
- **Test databases:** global setup uses `TEST_MYSQL_PROVISIONER_URL` and the real provisioning code to create
  `esimtest_platform` plus two tenant databases (`esimtest_t_1`, `esimtest_t_2`), each with its own MySQL user.
  Suites truncate tenant tables between runs. The prefix `esimtest_` can never match a real tenant DB.
- **Why test DBs instead of mocking Prisma:** the raw SQL, locks, triggers, CHECK constraints, unique keys,
  MySQL grants and the connection binding are what most needs testing, and a mock can't test them.
- E2E holds the tenant-isolation suites (tenant A/B, reseller A1/A2, every resource, read and write) and the
  "every mutating request writes an audit entry" assertion (5.6).
- **Parallel holds and charges on one wallet** (D43): the first Phase 1 integration test, on MySQL 8.0 in
  Docker.
- **Billing invariants** (D24): property-style tests over random sequences of assign / meter / post /
  top-up / fail / settle. After every step:
  - `balance = Σ ledger`;
  - `0 ≤ reserved ≤ balance`;
  - waiting holds are funded strictly oldest first;
  - no refund rows exist.

  Concurrency tests for funding vs posting on the same wallet.
- **Permissions** (D23): envelope ∩ role ∩ grants for every role, an envelope shrink taking effect on the
  next request, and grants above the envelope rejected (400).

**Connection isolation tests** (a user of tenant 1 can never get a connection to tenant 2):

| Test | Expected |
|---|---|
| Every e2e request made with a tenant-1 token | `TenantConnectionManager.acquire` is only ever called with `1` (spy over the whole suite), and no query reaches `esimtest_t_2` (MySQL general log check in CI) |
| Tenant-1 token with `tid` changed to 2 (re-signed with a wrong key, or unsigned) | 401; no tenant-2 connection opened |
| Users with the **same ID** exist in both tenant DBs (IDs are per database); a tenant-1 token for user 1 | only tenant 1's user 1 is ever loaded |
| Tenant-1 runtime MySQL user runs `SELECT 1 FROM esimtest_t_2.users` directly | MySQL access denied |
| Registry row for tenant 2 pointed at tenant 1's database | binding check fails; tenant 2 not served; tenant 1 data untouched |
| Tenant-1 client given a query with `tenantId: 2` (bypassing the scope) | tenant-guard extension throws; with the extension disabled, the singleton FK rejects the insert |
| `TenantDb.client(scope)` with no lease held | throws `NoTenantLeaseError` |
| Job run for all tenants | each tenant's `job_runs`/data change only in its own DB; a failure in tenant 1 doesn't stop tenant 2 |
| Webhook `/webhooks/yesim/1/<tenant 2's secret>/usage` | 404, nothing written anywhere |
| Suspended tenant / schema behind / `failed` schema | 401 / 503 / 503; no query reaches that tenant's DB beyond the binding check |
| Platform token on a tenant route; tenant token on `/platform/*` | 403 both |
| Creating a user whose username exists in the other tenant | 409 (directory); nothing written in either tenant DB |

## 12. Configuration (`.env.example`)

`.env.example` in the repository root is the committed template; the local `.env` is git-ignored. The Yesim
test account settings are grouped at the top of `.env` and defined once in `src/config/yesim-env.json`, which
`scripts/yesim-smoke.js`, `npm run postman:env` and, from Phase 2, `YesimClient` / `npm run tenant:supplier --
--from-env` (token stored encrypted, D44) all read (D96). The
provisioner URL lives in a separate git-ignored `.env.scripts` (template `.env.scripts.example`) that only the
scripts load, so the API, which refuses to start with it (A41), can share the local `.env`. **Yesim test
account credentials go only in the local `.env`**: never committed, and never written into docs, logs or test
fixtures (D91). Every Yesim setting is listed in `.env.example` with a placeholder value. Calls to Yesim need
the VPN connected (D90).

```
NODE_ENV=development
PORT=4000
CORS_ORIGINS=http://localhost:3000
JWT_SECRET=change-me-long-random
JWT_TTL=8h
COOKIE_SAMESITE=Strict
COOKIE_DOMAIN=
# platform (control) database: the only database URL the API has (D22). Local MySQL 8.0 in Docker (D89)
PLATFORM_DATABASE_URL=mysql://esim_platform_app:password@127.0.0.1:3306/esim_platform
PLATFORM_DB_POOL_SIZE=5
# tenant databases: connection details come from the platform registry, never from env
TENANT_DB_HOST=127.0.0.1                # default host for newly provisioned tenants
TENANT_DB_PORT=3306
TENANT_DB_PREFIX=esim_t_                # database and MySQL user = <prefix><tenantId>
TENANT_DB_POOL_SIZE=5                   # connections per tenant client (override per tenant in the registry)
TENANT_CLIENT_MAX=50                    # open tenant clients; least recently used idle one closed first
TENANT_CLIENT_IDLE_MS=600000            # idle tenant clients closed after 10 min
TENANT_REGISTRY_CACHE_S=30
TENANT_DB_ENC_KEYS=k1:<base64 32 bytes> # key ID -> AES-256-GCM key for stored DB passwords
TENANT_DB_ENC_KEY_ID=k1                 # key used for new encryptions
JOB_TENANT_CONCURRENCY=1
# scripts only, in .env.scripts (never in .env): the API refuses to start if this is set
# MYSQL_PROVISIONER_URL=mysql://esim_provisioner:<password>@127.0.0.1:3306
DB_TLS_CA_FILE=                         # A-DBTLS: verify the MySQL certificate (required in production)
TENANT_DB_APP_HOST=%                    # host part of CREATE USER for tenant users
# tests only
TEST_MYSQL_PROVISIONER_URL=mysql://root:password@127.0.0.1:3306
# Yesim. Global ceilings (apply to every tenant):
YESIM_ALLOW_WRITES=false
YESIM_DAILY_SALE_LIMIT=3
YESIM_MAX_TOTAL_SALES=15
YESIM_MAX_CONCURRENCY=2
YESIM_MIN_INTERVAL_MS=250
YESIM_TIMEOUT_MS=30000
YESIM_CONNECT_TIMEOUT_MS=10000
YESIM_LOG_RETENTION_DAYS=90                  # D40
YESIM_WEBHOOK_IPS=                           # optional allow-list of Yesim's webhook IPs (D62)
WEBHOOK_RATE_LIMIT_PER_MIN=1000              # D39
SUPPLIER_TOKEN_ENC_KEYS=k1:<base64 32 bytes> # AES-256-GCM keys for Yesim tokens (D44)
SUPPLIER_TOKEN_ENC_KEY_ID=k1
# Tenant 1's Yesim connection: read ONCE by `npm run tenant:supplier -- --tenant 1 --from-env`, which
# stores the token encrypted and the webhook secret as a SHA-256 in tenant_supplier_connections (D44).
# At runtime the API reads them from the platform DB, never from these variables.
YESIM_BASE_URL=https://ocs-api.yesim.app:7443
YESIM_PATH=/ocs-custo/as/v1
YESIM_V2_PATH=
YESIM_TOKEN=
YESIM_ACCOUNT_ID=
YESIM_RESELLER_ID=
YESIM_ACCOUNT_LABEL=live-test
YESIM_WEBHOOK_SECRET=
SALE_ESIM_SELECTION=account
YESIM_LIST_SUBSCRIBER_FIELD_STYLE=prefix
POOL_LOW_THRESHOLD=20
RUN_JOBS=false
JOB_LOCK_LEASE_S=120
JOB_LOCK_HEARTBEAT_S=30
ORDER_PENDING_STALE_MIN=5
RECONCILE_MIN_AGE_MIN=2
RECONCILE_CLOCK_SKEW_MIN=5
RECONCILE_MATCH_WINDOW_MIN=30
RECONCILE_MAX_CANDIDATES=200
RECONCILE_GIVE_UP_MIN=60
WAITING_PLAN_CANCEL_DAYS=30                  # D53 default (tenant setting overrides)
MFA_REQUIRED_ENFORCED=false                  # true from go-live: 2FA for every account (D86)
MAIL_TRANSPORT=log                           # log | memory (tests); SMTP in Phase 5
USAGE_METER_CRON=*/15 * * * *
USAGE_RATING_CRON=0 1 * * *
USAGE_POSTING_CRON=30 1 * * *
FUNDING_QUEUE_CRON=*/5 * * * *
PACKAGE_STATE_ALERT_MIN=15
PRICE_LIST_SYNC_CRON=10 2 * * *              # D85
MFA_ENC_KEYS=k1:<base64 32 bytes>        # TOTP secrets, AES-256-GCM
MFA_ENC_KEY_ID=k1
WEBAUTHN_RP_ID=localhost                 # production: the app domain (D15)
WEBAUTHN_RP_NAME=eSIM Platform
WEBAUTHN_ORIGINS=http://localhost:3000
USAGE_SYNC_GRACE_DAYS=3
LOW_STOCK_THRESHOLD=50
SMTP_HOST=
SMTP_PORT=587
SMTP_USER=
SMTP_PASS=
MAIL_FROM=
APP_BASE_URL=http://localhost:3000
SEED_TENANT_NAME=
SEED_TENANT_CURRENCY=EUR
SEED_ADMIN_USERNAME=admin
SEED_ADMIN_EMAIL=
SEED_ADMIN_PASSWORD=
```

`env.validation.ts` validates all of it at boot (types, ranges, `YESIM_MAX_TOTAL_SALES` = integer or
`unlimited`, `TENANT_DB_ENC_KEYS` = 32-byte keys including `TENANT_DB_ENC_KEY_ID`). The app refuses to start
on invalid config, or if `MYSQL_PROVISIONER_URL` is set. At boot it also warns if
`PLATFORM_DB_POOL_SIZE + TENANT_CLIENT_MAX × TENANT_DB_POOL_SIZE` exceeds 80% of MySQL's `max_connections`.

## 13. Database migrations by phase (Prisma Migrate)

- **Two migration histories** (D22): `prisma/platform/migrations` (applied once, to the platform DB) and
  `prisma/tenant/migrations` (applied to **every** tenant DB by the runner, §14.5). Each has its own
  `prisma.config.ts` and its own `_prisma_migrations` table in each database.
- `prisma/tenant/schema.prisma` **grows per phase**: only that phase's models are added. `Tenant`'s
  back-relation fields grow with them. The platform schema ships whole in Phase 1.
- Each phase runs `prisma migrate dev --create-only --name <phase>` against a dev database. The **raw SQL**
  for that phase (CHECK constraints, triggers; list in [schema-tenant.md](schema-tenant.md#raw-sql)) is appended to the
  generated `migration.sql` before applying.
- Deployment order, always: `npm run migrate:platform` -> `npm run permissions:sync` (D23) ->
  `npm run migrate:tenants` -> deploy the new app code.
  A failed runner stops the deploy.
- **Tenant migrations are expand-only** within one release (add tables, columns, indexes; never drop or
  rename). The code still running during the rollout must work on both the old and the new schema. Removing
  something takes two releases.
- Migrations are forward-only. A merged migration is never edited (Prisma checksums enforce this). Prisma's
  `_prisma_migrations` table replaces the planned `schema_migrations`.

| Migration | Database | Phase | Models |
|---|---|---|---|
| `platform_init` | platform | 1 | Tenant, TenantDatabase, TenantSupplierConnection, AuthChallenge, PlatformUser, PlatformPasswordReset, PlatformWebauthnCredential, PlatformMfaRecoveryCode, LoginIdentifier, PermissionModule, TenantFeature, RoleEnvelope, PlatformMeta, TenantMigrationRun, TenantMigrationResult, PlatformAuditLog, PlatformJobRun, PlatformJobLock |
| `phase1_core` | tenant | 1 | Tenant (singleton), User, WebauthnCredential, MfaRecoveryCode, StaffRole, StaffRolePermission, UserPermission, ResellerProfile, PasswordReset, Setting, AuditLog |
| `phase2_catalogue` | tenant | 2 | YesimApiLog, JobRun, JobLock, Zone, Country, Operator, ZoneOperator, Plan, PriceSync, PriceSyncRow, PriceListVersion, PriceListRate, ResellerPlan, Discount |
| `phase3_money_selling` | tenant | 3 | Customer, Wallet, WalletLedger, WalletHold, UsageCharge, TopupRequest, SalesDailyCounter, SaleCap, IdempotencyKey, Esim, EsimPackage, EsimPool, Order, InventorySnapshot, Alert |
| `phase4_usage` | tenant | 4 | WebhookEvent, UsageDaily, UsageDailyCountry |
| `phase5_alerts_documents` | tenant | 5 | AlertRule, Invoice, InvoiceItem, DocumentSequence, Notification (+ immutability triggers) |

`UsageCharge` ships in phase 3 (holds need it), but it's only written from phase 4, when `usageMeter`
exists.

Resellers are created in Phase 1, before wallets exist. From Phase 3 the reseller-create flow also creates the
wallet. Migration `phase3_money_selling` back-fills wallets for existing resellers and the tenant house wallet
(raw SQL `INSERT ... SELECT`); the runner applies it to each tenant DB in turn.

**Existing code from before the switch:** only `scripts/yesim-smoke.js`. It's a standalone Node script, not
Express code. It stays as-is until Phase 2 so it can run the moment credentials arrive. In Phase 2 it's ported
to `scripts/yesim-smoke.ts` (Nest standalone context on top of `YesimClient`, read-only), and the JS file is
deleted.

## 14. Database per tenant (D22)

### 14.1 Overview

```
                 MySQL server (one in v1)
  API + jobs ──> esim_platform  user esim_platform_app  registry, encrypted DB credentials, supplier configs,
                                                       platform_owner users, login directory, migration reports
             ──> esim_t_1       user esim_t_1           tenant 1: all business tables
             ──> esim_t_2       user esim_t_2           tenant 2: all business tables
  scripts    ──> (provisioner account: CREATE DATABASE / USER / GRANT, migrations; never the API)
```

- **One platform client** (`PlatformPrismaService`). Used only by `src/platform/*`, `modules/tenants` and the
  auth directory lookup.
- **Tenant clients only from `TenantConnectionManager`.** No tenant URL in env, no injectable tenant client,
  no "default" tenant. A tenant repository gets its client from `TenantDb.client(scope)`, so the database is
  always the scope's tenant's.
- **Where the tenant ID comes from**, and nowhere else:

  | Caller | Source |
  |---|---|
  | HTTP (authenticated) | JWT `tid`, signed, then checked against the user row in that tenant's DB |
  | Login, forgot password | the platform login directory (§14.4) |
  | Reset password | the tenant ID packed into the reset token (§14.4) |
  | Webhooks | URL `:tenantId`, accepted only with that tenant's own secret |
  | Jobs | the platform registry (§14.7) |
  | Scripts | `--tenant N` |

- ScopeService, guards, the permission envelope and reseller/assistant isolation are **unchanged**: they
  isolate inside one tenant. The tenant boundary is now physical.

### 14.2 `TenantConnectionManager` (`src/prisma/tenant-connection-manager.ts`)

```ts
acquire(tenantId: number): Promise<TenantLease>   // { tenantId, client, release() }
invalidate(tenantId: number): void                 // registry, credentials or supplier config changed
```

1. **Registry check** (`TenantRegistryService`, platform DB, cached `TENANT_REGISTRY_CACHE_S`, default 30 s;
   the platform API invalidates its own process at once):

   | Registry state | Result |
   |---|---|
   | unknown, `provisioning`, `provisioning_failed`, `archived` | `TenantUnavailableError` (generic 401 at login/auth, 404 for webhooks) |
   | `suspended` | generic 401 |
   | `schemaStatus = 'failed'`, or `schemaVersion` older than the code's `TENANT_SCHEMA_VERSION` | 503 `TENANT_MAINTENANCE` |
   | `active`, schema ok (also while `migrating`: migrations are expand-only, §13) | lease |

2. **Cached client**: `Map<tenantId, { client, inFlight, lastUsedAt }>`. Creation is **single-flight** (one
   pending promise per tenant), so concurrent first requests create one client.
3. **Client creation**: decrypt the password (AES-256-GCM, `encKeyId`), then
   `new TenantPrismaClient({ adapter: new PrismaMariaDb({ host, port, user, password, database, connectionLimit }) })`
   with the tenant-guard extension bound to `tenantId`. `connectionLimit` = the registry's `poolSize` or
   `TENANT_DB_POOL_SIZE` (default 5). The decrypted password lives only in that call.
4. **Binding check** (once per client): read the one row of the database's `tenant` table. Its `id` must equal
   `tenantId`. Otherwise: close the client, log `TENANT_DB_MISMATCH` at error level, refuse the tenant. This
   catches a registry row pointing at the wrong database.
5. **Limits**: at most `TENANT_CLIENT_MAX` (default 50) open clients. When full, the least recently used
   client with `inFlight = 0` is closed; if none is idle, 503 `TENANT_CAPACITY`. A sweep every 60 s closes
   clients idle for `TENANT_CLIENT_IDLE_MS` (default 10 min) with `$disconnect()`.
6. **Leases**: `acquire` increments `inFlight`, `release` decrements it. A client is never closed while
   leased. Holders:
   - HTTP: `JwtStrategy` (or the auth/webhook code for public routes) acquires; release on the response's
     `close` event.
   - Jobs: one lease per tenant iteration.
   - Scripts: one lease for the run.
7. **`invalidate(tenantId)`** (credential rotation, registry change): new leases get a new client; the old one
   is closed when its last lease is released.
8. **Shutdown**: `onApplicationShutdown` disconnects every client.

Connection budget: `PLATFORM_DB_POOL_SIZE + TENANT_CLIENT_MAX × TENANT_DB_POOL_SIZE` must stay under MySQL's
`max_connections` (checked at boot, §12). With 50 × 5 + 5 = 255, the MySQL default of 151 must be raised, or
the limits lowered, before tenant count grows. v1 with one or two tenants uses about 15.

### 14.3 Request flow

```
Cookie JWT { sub, kind: 'tenant', tid, role, rid, tv }
 JwtStrategy.validate
   lease = connections.acquire(tid)                          registry + schema check, cached client
   user  = usersRepo.findAuthUser(ScopeService.system(tid, 'auth'), sub)
                                                             tenant DB: WHERE id = sub AND tenant_id = tid
   checks active, tv, reseller active  ->  AuthUser { kind: 'tenant', id, tenantId: tid, ... }
   res.once('close', () => lease.release())
 PrincipalKindGuard -> RolesGuard -> PermissionsGuard
 Service:     scope = ScopeService.forUser(user)             tenantId only from AuthUser
 Repository:  db = tx ?? this.tenantDb.client(scope)         the leased client of scope.tenantId
```

- `TenantDb` (`src/prisma/tenant-db.service.ts`) is a plain singleton:
  - `client(scope)` returns the **already leased** client for `scope.tenantId`. It throws
    `NoTenantLeaseError` if there is none, so code can't open a connection on a path that skipped
    authentication.
  - `runInTx(scope, fn, opts)` = `client(scope).$transaction(fn, { isolationLevel: 'ReadCommitted', ...opts })`.
- **Platform tokens** (`kind: 'platform'`, no `tid`) are loaded from `platform_users`. `PrincipalKindGuard`
  accepts them only on controllers marked `@PlatformApi()` (the `tenants` module) and rejects tenant tokens
  there: 403 either way. `ScopeService.forUser` also throws for a platform principal.

### 14.4 Login directory

**Login** (`POST /auth/login`, no tenant field):
1. Normalise the identifier (trim, lower-case). It's an email if it contains `@`, else a username.
2. Look it up in `login_identifiers` (`status = 'active'`). Not found: compare against a dummy bcrypt hash
   (same timing), generic 401.
3. `platform_user` -> load `platform_users`. `tenant_user` -> `acquire(tenantId)` (suspended or unavailable
   tenant: generic 401), then load `users WHERE id = userId AND tenant_id = tenantId`.
4. The loaded user's username or email must still equal the identifier. If not: generic 401, and log
   `DIRECTORY_MISMATCH` for `directoryReconcile` to fix.
5. bcrypt compare, lockout counters (in the account's own DB), cookie with `kind` and `tid`.

**Passkey login** (D32, discoverable credential, no username):
1. `POST /auth/passkeys/login/options` returns a challenge (no allow-list).
2. The browser returns an assertion whose `userHandle` is the user's random WebAuthn handle.
3. Look the handle up in `login_identifiers` (type `passkey_handle`) -> tenant + user, or a platform user.
4. Acquire the tenant, load the credential by `credentialId` in that DB, verify the signature and counter.
5. Issue the session. A passkey counts as both factors, so no second step.

**Forgot / reset password:** the email is looked up the same way. The reset token is created in the
account's own database. The link carries `<tenantId>.<random>` (or `p.<random>` for platform users). On reset,
only the SHA-256 of the random part is looked up, and only in that one database. A tampered tenant ID finds
nothing: 400.

**Writes** (reserve -> commit -> confirm). A transaction can't span two databases, so:

| Action | Steps |
|---|---|
| Create a user (users, resellers, assistants, provisioning) | 1. `reserve(username, email, tenantId)` inserts both rows as `reserved` (unique violation -> 409 `USERNAME_TAKEN` / `EMAIL_TAKEN`). 2. The tenant transaction creates the user and its audit row. 3. `confirm` sets `userId`, `active`. If step 2 fails: `release` deletes the reservations |
| Change username (admin) or email | Reserve the new value -> tenant transaction -> confirm the new row and delete the old one |
| Disable a user | Nothing in the directory. Identifiers are never released, so names are never reused |

- **Repair:** if the process dies between steps, `directoryReconcile` (every 10 min) takes reservations older
  than 15 minutes. If the tenant DB has a user with that value, it confirms the reservation; otherwise it
  deletes it. The tenant DB is the source of truth.
- A daily full pass compares each tenant's users with the directory, repairs from the tenant side, and records
  what it fixed in `platform_job_runs.stats` and `platform_audit_logs`.
- Tenant DBs keep their own unique indexes on username and email as a second check.

### 14.5 Tenant migration runner (`npm run migrate:tenants`)

```
npm run migrate:platform                    prisma migrate deploy, platform config
npm run migrate:tenants                     all tenants with a database (not archived), in ID order
npm run migrate:tenants -- --tenant 3       one tenant
npm run migrate:tenants -- --dry-run        pre-flight + pending migrations per tenant, changes nothing
npm run migrate:tenants -- --resume         after a fix: start again; done tenants report up_to_date
```

1. Take the platform lock `migrate:tenants` (`platform_job_locks`), so two runners can't overlap and
   provisioning waits. Check the platform DB is fully migrated; refuse otherwise.
2. **Target** = newest folder in `prisma/tenant/migrations`. The same name is compiled into the app as
   `TENANT_SCHEMA_VERSION`.
3. **Pre-flight on every tenant, changing nothing:** connect (provisioner account), run Prisma's migration
   status. Any unreachable database, failed or unfinished migration, or unexpected history -> the run is
   recorded as `aborted` with each tenant's reason, exit 1. **Nothing has been changed.**
4. Then, **one tenant at a time**:
   1. Set `schemaStatus = 'migrating'` (jobs skip the tenant; requests are still served, §13 expand-only).
   2. Run `prisma migrate deploy` with the tenant's URL passed in the child's environment (never on the
      command line, never logged).
   3. Success: `schemaVersion = target`, `schemaStatus = 'ok'`, result `applied` or `up_to_date`.
   4. Failure: `schemaStatus = 'failed'`, `lastMigrationError`, result `failed`. Every remaining tenant is
      recorded as `not_attempted`, the run as `failed`, exit 1. **The runner stops here.**
5. Print and store the report: one line per tenant (from version, to version, outcome, duration, error).

**Why a mixed state is never silent:**
- Every tenant's version is recorded, and the failed run names the tenant and the error.
- The non-zero exit stops the deploy, so new code never meets old tenant schemas by accident.
- If new code does run against a tenant that's behind or `failed`, that tenant (only) gets 503
  `TENANT_MAINTENANCE`, it's logged at boot, and `/health` reports `tenantsUnavailable: <count>` (count only;
  the names are on `GET /platform/tenants`).
- MySQL DDL isn't transactional, so a failed migration can leave its tenant half-applied. The fix is manual
  (repair, then Prisma's `migrate resolve`), then `--resume`. Keeping migrations small limits the damage.

### 14.6 Tenant provisioning (`npm run tenant:provision`)

```
npm run tenant:provision -- --slug acme --name "Acme Ltd" --currency EUR \
    --admin-username acme.admin --admin-email ops@acme.example
npm run tenant:provision -- --resume 7      continue a provisioning_failed tenant from its last step
npm run tenant:provision -- --abort 7       never-activated tenant only: drop its DB and user, release names
npm run tenant:supplier  -- --tenant 7 --from-env T7    write tenant_supplier_connections: token encrypted,
                                                        webhook secret hashed, allowWrites false (D44)
```

Each step is idempotent and recorded in `tenants.provisioningStep`:
1. Validate input; take the `migrate:tenants` platform lock; **reserve** the admin's username and email in
   the directory (409 if taken).
2. Insert `tenants` (`status = 'provisioning'`) -> ID `N`.
3. Provisioner account: `CREATE DATABASE IF NOT EXISTS esim_t_N`, `CREATE USER IF NOT EXISTS esim_t_N` with a
   random 64-hex password, `GRANT SELECT, INSERT, UPDATE, DELETE ON esim_t_N.*` (schema-platform.md §3.2).
4. Encrypt the password and insert `tenant_databases`.
5. Apply tenant migrations to `esim_t_N` (the runner's single-tenant path) and record `schemaVersion`.
6. **Seed through the tenant's own runtime client** (which also proves its grants work):
   - the `tenant` row (ID `N`, name, currency, timezone);
   - default settings;
   - the first admin, with `mustChangePassword`. A random one-time password is printed once to the terminal,
     never logged or stored in plain text;
   - from Phase 3 on, the house wallet. Seed steps run according to the schema version.
7. Insert the tenant envelope (`tenant_features`): every catalogue module flagged `defaultForAllTenants`, at
   `manage`, unless `--features` says otherwise (D23).
8. Confirm the directory reservations; set `status = 'active'`, `activatedAt`; platform audit entry; release
   the lock.

On failure: `status = 'provisioning_failed'`, the step and error are stored, and the reservations are kept so
nobody takes the names meanwhile. `--resume` continues; `--abort` cleans up.

**Tenant 1 / local setup:** `npm run db:setup` = `migrate:platform` + `tenant:provision` for tenant 1 from the
`SEED_*` env + `tenant:supplier --tenant 1 --from-env`. A `platform_owner` is created only with the explicit
`--platform-owner` option, when a second tenant is coming (D14).

Also: `npm run tenant:rotate-credentials -- --tenant N` (new MySQL password: `ALTER USER`, re-encrypt,
`invalidate`) and `-- --reencrypt` (move every stored password to `TENANT_DB_ENC_KEY_ID`).

### 14.7 Jobs across tenants

- The cron handler fires once per job and calls `TenantJobRunner.forEachTenant(jobName, fn)`:
  1. Tenants = registry rows with `status = 'active'` and `schemaStatus = 'ok'`. Supplier jobs (catalogSync,
     inventorySync, usageSync, usageMeter, packageSync, reconcileOrders, poolSync, fundingQueue) also need an active supplier config
     with a stored token; others are logged as skipped.
  2. For each tenant, in ID order, `JOB_TENANT_CONCURRENCY` at a time (default 1):
     `acquire(tenantId)` -> `JobRunnerService.run(jobName, tenantId, ...)` (lock and `job_runs` in that
     tenant's DB) -> the job with `ScopeService.system(tenantId, jobName)` and
     `SupplierRegistry.forTenant(tenantId)` -> `release`.
  3. An error in one tenant is caught, recorded in that tenant's `job_runs` and logged; the loop continues.
- Each tenant's Yesim limiter is separate (its own account), so tenants don't slow each other down at Yesim.
- Platform jobs (`directoryReconcile`, `platformHousekeeping`) run once, on the platform DB, with
  `platform_job_locks` and `platform_job_runs`.

### 14.8 Isolation between tenants, layer by layer

| # | Layer | Stops |
|---|---|---|
| 1 | Separate database + MySQL user with DML rights on that database only | any query from tenant 1's connection touching tenant 2's data, even hand-written SQL naming `esim_t_2` |
| 2 | Tenant ID only from the signed JWT / directory / registry / URL + per-tenant secret; clients only from `TenantConnectionManager`; repositories only via `TenantDb.client(scope)` | code picking the wrong tenant's connection |
| 3 | Binding check on the singleton `tenant` row at client creation | a registry row pointing at the wrong database |
| 4 | Tenant-guard extension: `tenantId` present **and equal to the client's tenant** | a query built with another tenant's ID |
| 5 | `tenant_id` FK to the singleton row | writing a row with another tenant's ID |
| 6 | Tests (§11) | regressions in any of the above |
