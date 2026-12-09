# eSIM Management Platform: Backend Build Spec (v1)

This document specifies the backend of a multi-tenant eSIM management platform, built from scratch in this
repository. Work is split into the phases in section 12. **Each phase ends with a review checkpoint: summarise
what was built and any assumptions made, then pause until the phase is approved.** Phases are done in order.

Decisions are worked into the sections below. The decision log, with each decision's status and what it
replaces, is **[docs/decisions.md](docs/decisions.md)**; it wins over this file if the two ever disagree.
Read [docs/CONVENTIONS.md](docs/CONVENTIONS.md) and docs/decisions.md before any work.

## Changed in this update (2026-12-09: billing, usage and Yesim model, tenant 1)

The multi-tenant design is unchanged: tenant resolution, per-tenant databases, roles, permissions and 2FA
stay as they are. What changes is how tenant 1 works inside. Decisions D102–D110; the change plan, with
schema changes, code to delete and open items, is [docs/change-plan-2026-12-billing-usage.md](docs/change-plan-2026-12-billing-usage.md).

- **One Yesim OCS platform, one set of credentials.** Yesim "accounts" are only **eSIM groups**, synced and
  shown as groups, never as resellers. Resellers exist only in our database (§5).
- **Holds are gone.** No money is reserved when a plan is sold. Wallets are **prepaid credit**; usage is
  charged as it is collected. Funding queue, awaiting-funds plans, refill holds, outstanding amounts and
  estimated/re-priced charges are removed (§6).
- **Sale gate:** no new sale or add plan while the seller's credit is below their stop threshold (§6).
- **Two credit transaction types:** top-up (real money, receipt) and adjustment (correction, reason, no
  receipt). Ledger rows are permanent (§6).
- **Pricing per usage record:** charge = Yesim `resellerCost` × (1 + markup %), then the discount. Our cost,
  markup, discount and charge are stored on every charge line (§6).
- **Usage collection** (`usageCollect`, every 15 minutes by default) reads `subscriberUsageOverPeriod` per
  eSIM behind a replaceable **usage source** interface, saves every record and charges each one exactly once
  (§6, §7). It replaces `usageMeter`, `usageSync`, `usageRating` and `usagePosting`.
- **Stop and restore service:** below a wallet's stop threshold (default €10) we block that wallet's
  packages at Yesim, and unblock only those we blocked once credit is back above it. The house wallet
  follows the same rule (§6).
- **Credit alert rules**, a **credit usage** page for resellers, the same view with cost and margin for
  admins, and an **overspend report** (§8).
- **Sale outcome:** any Yesim error answer is a definite failure, except error 18; "no answer" and error 18
  are uncertain (§5).
- **Yesim connection page** lists the eSIM groups with their `packageOnly` flag and warns when it is false.

Items marked **OPEN** below are not decided: each is a setting or a marked TODO, listed in the change plan
and in docs/open-questions.md.

---

## 1. What the product is

- Our company buys eSIMs in bulk from **Yesim** (an eSIM supplier) and sells them to **resellers** and to our
  own **end customers**. Later, the platform will be sold as SaaS to network providers (more tenants).
- Yesim does all the eSIM work (stock, plans on eSIMs, usage metering, SM-DP+). We talk to it only through the
  **Yesim OCS API**. Docs are in `docs/reference/yesim-api/` (API_V1.md, API_V2.md, OcsObjects.md,
  customer_notification.md) and a simplified guide is in `docs/reference/Yesim_OCS_API_Simple_Guide.pdf`.
  These are the reference for everything Yesim-related.
- **Rule:** never re-implement an eSIM function Yesim already provides. Our backend owns only what Yesim does
  not know about: tenants, users, roles, permissions, resellers, assistants, wallets, discounts, prices,
  ownership of eSIMs, customers, invoices, reports, audit logs.
- This backend serves a separate React frontend (built later). It is a JSON API only.

## 2. Tech stack and conventions

- Node.js (LTS), **NestJS** (current stable), **TypeScript in strict mode**.
- **MySQL** with **Prisma** (`prisma/schema.prisma`, `prisma migrate` for forward-only migrations).
  Raw SQL through Prisma (`$queryRaw` / `$executeRaw`) only where needed: `SELECT ... FOR UPDATE` on wallet rows
  inside transactions, and heavy report queries.
- **Locking (D42):** balance and counter changes are single updates inside the transaction, never
  read-then-write: credit and usage debits are `UPDATE ... SET balance = balance ± X`; anything that must not
  pass a limit is a conditional update (`... WHERE id = ? AND balance >= X`, then check exactly one row
  changed). So the wallet `SELECT ... FOR UPDATE` above is not needed; runtime raw SQL is left for heavy
  reports and the pool's `SKIP LOCKED`.
- **Database per tenant (D22):** one platform (control) database plus **one MySQL database per tenant**, all on
  the same MySQL server for now, each tenant with its own MySQL user that has rights only on its own database.
  Separate Prisma schemas and clients for the platform database and the tenant databases.
- Auth: Passport JWT strategy reading the JWT from an **httpOnly, Secure, SameSite cookie**; passwords with bcrypt.
- `helmet`, CORS (credentials, origin from config), `@nestjs/throttler` for rate limits, `@nestjs/schedule` for
  jobs, `@nestjs/config` with validated env (fail fast on missing or invalid values), `class-validator` +
  `class-transformer` DTOs with a global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`),
  `pdfkit` for PDFs, `nodemailer` for email.
- Tests: Jest with `@nestjs/testing`; e2e tests with `supertest`.
- All config from `.env` (provide `.env.example`, never commit secrets).
- Money stored as `DECIMAL(14,4)` (per-MB rates `DECIMAL(14,6)`; Prisma `Decimal`, never JS floats for money); data amounts stored as **bytes**
  in `BIGINT UNSIGNED`; all times stored in **UTC**. Unit conversion (MB/GB/TB) happens only at the API response layer.
- **Currency:** one currency per tenant in v1. Tenant #1 uses the currency Yesim bills us in (**EUR**,
  configurable at seed time), so v1 needs no exchange-rate conversion. The currency code is still stored on
  every wallet, plan and order (and ledger row, usage record, charge line, price list, top-up request,
  invoice), so multi-currency can be added later.
- Every table that holds business data has `tenant_id`, kept in the tenant databases as an extra safety check.
  Every query is tenant-scoped. No exceptions.

## 3. Architecture (NestJS modules, layered inside each module)

```
src/
  main.ts                 bootstrap: helmet, cookie-parser, CORS, global pipes, filters, interceptors
  app.module.ts
  config/                 typed, validated configuration (app, database, auth, yesim)
  prisma/                 PrismaModule, PlatformPrismaService, TenantConnectionManager (per-tenant clients, D22)
  platform/               tenant registry, login directory, provisioning + migration runner code (D22)
  common/
    guards/               JwtAuthGuard, RolesGuard (RBA), PermissionsGuard (ABA: feature View/Manage)
    decorators/           @Public(), @Roles(), @RequirePermission(module, level), @CurrentUser()
    scope/                ScopeService: tenant / reseller / assistant ownership filters (ABA)
    filters/              global exception filter -> one consistent error JSON shape
    interceptors/         audit-log interceptor, request logging
    utils/                units (bytes <-> MB/GB/TB), money, dates, qr (LPA string -> QR), errors
  modules/                one folder per resource:
    auth, users, tenants, staff-roles, resellers, assistants, customers, plans, reseller-plans,
    discounts, coverage, esims, orders, wallets, topup-requests, inventory, usage, credit-alerts,
    reseller-service, dashboard, alerts, notifications, invoices, settings, audit-log, webhooks,
    yesim-admin, health
  suppliers/
    supplier.interface.ts business-level supplier contract
    yesim/                YesimClient (the ONLY code that calls Yesim), YesimSupplier, errors.ts
  usage-sources/          UsageSource interface + PerEsimUsageSource (subscriberUsageOverPeriod); a bulk
                          source can replace it later without touching wallets or pages
  jobs/                   catalogSync, yesimAccountSync, inventorySync, packageSync, usageCollect,
                          serviceEnforcer, reconcileOrders
prisma/                   platform/ and tenant/: schema.prisma + migrations/ each (D22)
scripts/                  manual ops scripts (run a job once, yesim smoke test, provision a tenant, migrate all
                          tenants). Never run automatically.
test/                     e2e tests
```

Inside every module the same three layers, in this direction only:

```
*.controller.ts  ->  *.service.ts  ->  *.repository.ts  ->  tenant Prisma client (TenantConnectionManager, D22)
                         \-> suppliers (YesimSupplier) -> Yesim OCS API
```

- **Controller:** HTTP only: routes, DTOs, guards and decorators (`@Roles`, `@RequirePermission`). No business
  logic, no database access.
- **Service:** business rules, validation beyond DTOs, orchestration, transactions.
- **Repository:** the **only** layer that queries the database. Every repository method takes the request scope
  (from `ScopeService`) so tenant and ownership filtering cannot be forgotten. The scope's tenant also selects
  the database connection (D22).
- **Guards** run in this order: `JwtAuthGuard` (global, `@Public()` to opt out) -> `RolesGuard` ->
  `PermissionsGuard`. Data-level ABA (which rows) is enforced by `ScopeService` in repositories.
- **Suppliers:** services call the supplier interface, never Yesim commands directly, so another supplier can be
  plugged in later per tenant. `YesimClient` is the single function that sends commands to Yesim (section 5).
- **Jobs:** `@nestjs/schedule` cron jobs, each with a lock so it never runs twice in parallel, each writing a
  `job_runs` record, each also runnable manually from `scripts/`.
- **Tests:** unit tests next to the code (`*.spec.ts`): service tests mock repositories and suppliers; repository
  tests use a test database or mock `PrismaService`; `YesimClient` tests mock `fetch`. e2e tests in `test/`.
  **No test ever calls the real Yesim API.**

Also maintain `docs/CONVENTIONS.md`: a short summary of this architecture and the rules in this spec, kept up
to date as the project grows.

## 4. Roles, tenants and permissions

Levels:

| Level | Role | Scope |
|---|---|---|
| 0 | `platform_owner` | Manages tenants (schema + minimal endpoints only in v1). Lives in the platform database (D22) |
| 1 | `admin` | Everything inside their tenant |
| 1 | `staff` | Inside their tenant, limited by a staff role's permissions (support, finance…) |
| 2 | `reseller` | Only their own resources |
| 3 | `assistant` | Created by a reseller; only their reseller's resources; only toggled modules |

- Our company is tenant #1. Seed: one tenant (currency EUR by default), one admin user who
  must change their password on first login, and default settings (plus the house wallet from Phase 3). The
  seeded admin is **not** a `platform_owner`. That role is seeded separately, by an explicit script option,
  only when a second tenant is coming.
- **Usernames and emails are globally unique** across the platform in v1, so login needs no tenant field. With
  a database per tenant, a platform login directory (username/email -> tenant) enforces this and routes login
  (D22).
  When white-label domains arrive, the tenant will come from the host and uniqueness can become per tenant.
- Permission **modules** (match the frontend sidebar):
  `dashboard, esims, usage, inventory, alerts, plans, reseller_plans, price_lists, coverage, discounts,
  resellers, customers, assistants, wallets, transactions, topup_requests, invoices, users, staff_roles,
  settings, yesim_connection, audit_log, sell_esim, team, profit_reports` (D65: `plans` = real Yesim plans,
  admin/staff only; `reseller_plans` for resellers; `profit_reports` admin only). Default envelopes:
  docs/permissions.md §4.
- Each module has `can_view` and `can_manage`; `can_manage` implies `can_view`.
- **Permissions (D23, [docs/permissions.md](docs/permissions.md)):**
  - The **catalogue** (`permission_modules`), the **tenant envelope** (`tenant_features`) and the **role
    envelopes** live in the **platform DB**. The catalogue is defined in code and synced to the platform DB on
    deploy.
  - **Staff-role grants** and **assistant toggles** live in the **tenant DB**.
  - **Effective permission = tenant envelope ∩ role envelope ∩ grants**, calculated on every request, never
    copied. Admins and resellers have implicit full grants (their envelopes limit them).
- An assistant's permissions can never exceed their reseller's. Assistants cannot create assistants.
- `team` is the reseller's "My team" page (their own assistants). `assistants` is the admin/staff overview of
  all assistants across resellers. One `/assistants` resource serves both, scoped by role. Assistants never
  get `team`.
- **Only `admin` can change any account's username.** Everyone can change their own password.
- **2FA (D32, D86)** is **required for every account** (admin, staff, reseller, assistant, and platform
  owners) from go-live; a passkey may replace password + 2FA (details in section 10).
- Every create/update/delete and every Yesim write is written to `audit_logs`
  (who, tenant, action, entity, entity id, before/after JSON, IP, time).

## 5. Yesim integration rules (read the docs for details)

- **One Yesim OCS platform, one set of credentials** per tenant. Yesim does not know our resellers; they
  exist only in our database. **All usage, resellers' customers included, is charged by Yesim to our one main
  balance**, and Yesim stops service only when that main balance is empty. Charging resellers and stopping
  their service is our job (§6).
- **Yesim accounts are eSIM groups** (for example one group per phone model), not resellers. They are synced
  from `listResellerAccount` into our `yesim_accounts` table and shown as groups, each with its
  `packageOnly` flag. Our groups must be **package only**, so usage never continues on pay-as-you-go after a
  package ends: the connection page warns about every group where `packageOnly` is false.
- Not REST: **one URL**, always `POST`, JSON body whose **first key is the command name**:
  `{ "affectPackageToSubscriber": { ... } }`. Some commands take a plain number instead of an object.
- **Path:** `/ocs-custo/as/v1?token=...` accepts every command. The API's own error listing names 62
  commands: the 60 documented ones plus `changeNetworkProfileOfLocationZone` and `getResellerApiAccount`.
  Neither is a bulk usage command.
- Auth: `?token=` query param. Our source IP must be whitelisted by Yesim. Today that's our **office
  network's** IP, so every call to Yesim runs from the office; automated tests never call Yesim (D90, D100).
  **An nginx HTML 403 means our IP is not whitelisted** (the request never reached the API); a JSON error
  means the API received the request. Both point at the office-network hint.
- Every answer has `status.code` (0 = OK). Map all error codes from the docs to a `YesimError` with a clear
  message.
- **Data quantities are bytes; every Yesim date is UTC.**
- **Sale outcome** (`affectPackageToSubscriber`, new eSIM and add plan; Yesim confirmed this):
  - **Any Yesim error answer** (a JSON answer with `status.code` ≠ 0) means the sale **definitely failed**:
    order `failed`, nothing charged. **Exception: error 18 (TIMEOUT) stays uncertain** until Yesim confirms
    it specifically.
  - A network error that shows the request never reached Yesim (ECONNREFUSED, ENOTFOUND, EAI_AGAIN,
    UND_ERR_CONNECT_TIMEOUT, a TLS certificate-verification error, the nginx 403) is also a definite failure.
  - **"No answer"** (a timeout after sending, a dropped connection, ECONNRESET, "socket hang up", a non-JSON
    body) and **error 18** are **uncertain**: order `needs_check`, resolved by reconcile (§6). The
    classification lives in one file (`src/suppliers/yesim/errors.ts`).
  - **All other commands:** "no answer" and error 18 are uncertain; any other error answer is a failure.
- **V1 only** (D97): `moveSubscriberRangeToAccount` isn't used. One endpoint setting, `YESIM_URL`, plus
  `YESIM_TOKEN`; everything else is discovered (D98). Reconcile reads a subscriber's packages with
  **V1** `listSubscriberPrepaidPackages`; V2 is revisited when recurring plans are added.
- Docs inconsistencies to handle: `listSubscriber` uses `imsiPrefix`/`iccidPrefix`/`msisdnPrefix` in
  examples but `imsi`/`iccid`/`msisdn` in the table: make the field names configurable in one place.
  `getSimProviderStatus` takes the **eSIM id**, not the subscriber id.
- **`subscriberUsageOverPeriod`** (verified):
  - accepts only `subscriber` and `period`; there is no account or bulk option (confirmed from the API's own
    error message);
  - `subscriber` takes exactly one of `subscriberId`, `iccid`, `imsi`, `msisdn`, `multiImsi`,
    `activationCode`. **We always send `subscriberId`**;
  - the period is at most **7 days**, both dates included;
  - the answer holds `usages[].subsPeriodUsages[].subsDailyUsages[]`; each item is one **usage record** with
    `subscriberId`, `sessionId`, `usageDateUtc`, `usageType`, `quantity` (bytes for data), `resellerCost`
    (our cost, EUR), `resellerPrepaidPackageQty`, `mcc`, `mnc`, `country`, `operator`, `accountId`, `imei`,
    `rat`, `apn` and more;
  - usage type codes: 1 = MOC, 15 = MTC, 21 = MO-SMS, 22 = MT-SMS, **33 = Data**, 40 = MOC VoIP,
    41 = MTC VoIP;
  - error **100** = too many requests (back off and retry), error **18** = timeout (retry later).
- **Blocking a package:** `modifySubscriberPrepaidPackageStatus` with `active: false` (unblock: `true`).
- **Plan activation (D27):** `activate now` = `validityPeriod`, `first use` = no period, `set date` =
  `activePeriod {start, end}` on `affectPackageToSubscriber`.
- **Log every Yesim call** to `yesim_api_logs` (command, sanitised request, status code, duration, time).
  Never log the token, PIN/PUK or activation codes.
- **Yesim accounts.** Besides our production account, Yesim provides a **live test account**. It's a real
  Yesim account, separate from production, and behaves exactly like one:
  - 25 real, working eSIMs on real networks.
  - Plans can be set up as we need.
  - Web-interface access (where webhook URLs are configured).
  - No rate limit, available as long as we need it.
  - Packages assigned there **may cost real money** (not yet confirmed).

  Each tenant uses one Yesim account at a time, set in its **supplier connection** in the platform DB (D22).
  **The Yesim token is stored there encrypted at rest (AES-256-GCM, D44), with the key only in the server
  environment. It's never returned by any API or logged, and only `YesimClient` decrypts it, per request or
  job.** The account is labelled `live-test` | `production` in logs, scripts and the
  connection page. A Yesim account belongs to one tenant.
- **eSIMs are scarce and non-renewable.** Every new-eSIM sale permanently consumes one; an assigned eSIM never
  returns to Free. **Add plan** reuses an eSIM and consumes none.
- **Safety switch:** env `YESIM_ALLOW_WRITES=false` by default (the master switch), and per tenant
  `allowWrites`. Unless both are on, any command that changes data (affect*, modify*, delete*, clean*,
  create*, move*, change*, set*, send*, push*, reset*, hlrSet*) is rejected before sending.
- **Daily sale limit:** per tenant per UTC day, counting **attempts** of `affectPackageToSubscriber` (new
  eSIMs and add plan, whatever the outcome).
  - Tenant setting `daily_sale_limit` (default 200).
  - Hard ceiling from env `YESIM_DAILY_SALE_LIMIT` (and the tenant supplier row). The effective limit is the
    lowest.
  - `.env.example` ships with `YESIM_DAILY_SALE_LIMIT=3` (live-test value). Production raises it explicitly.
- **Total sale cap:** env `YESIM_MAX_TOTAL_SALES` (default **15**) is the total number of new-eSIM sales ever
  allowed against a Yesim account.
  - **Counts:** new-eSIM orders in status `pending`, `completed`, `needs_check`.
  - **Doesn't count:** `failed` orders (the eSIM wasn't consumed) and add-plan orders. Add plan still counts
    toward the daily limit.
  - When reached, new sales return **503 `SALE_CAP_REACHED`** with a clear message, before Yesim is
    called. Production sets `YESIM_MAX_TOTAL_SALES=unlimited` explicitly.
- **Automated tests never touch any real Yesim account**, test or production. The client is mocked in every
  test, and it refuses to send under `NODE_ENV=test`.
- **Live testing is manual,** following `docs/live-test-plan.md`. The first step is always
  `npm run yesim:smoke`, which sends only read commands and refuses any write.
- Resellers do NOT exist in Yesim; ownership of each eSIM is tracked only in our `esims` table. Resellers
  have **no dedicated stock**: every sale comes from our shared stock. There is **no stock-moving endpoint**
  in v1: `moveSubscriberRangeToAccount` isn't used (D97).
- **Which eSIM group new sales draw from** is **OPEN** (change plan, item 4): a setting per reseller
  (`reseller_profiles.sale_yesim_account_id`), falling back to the tenant setting
  `default_sale_yesim_account_id`.

## 6. Business rules

**Wallets and credit (D103, D104; full design in [docs/billing.md](docs/billing.md)):**
- **Prepaid credit.** What a reseller pays becomes **wallet credit**. All their eSIMs draw from it. The
  **house wallet** pays for our direct sales the same way, at our Yesim cost.
- **No holds.** Nothing is held or reserved when a plan is sold. There is no funding queue, no awaiting-funds
  plan, no refill hold and no outstanding amount. A wallet has one money figure: its **balance** (= the sum of
  its ledger rows).
- **Sale gate (one rule).** **No new sale or added plan while the seller's credit is below their stop
  threshold** (409 `INSUFFICIENT_CREDIT`). Credit must also be above zero, so a threshold of 0 still refuses
  at exactly zero. It applies to resellers and to direct sales from the house wallet alike.
- **The house wallet follows the same stop rule** as resellers (its own stop threshold, the same mechanism;
  below). So it does not go negative in normal running; usage collected between a stop and the block taking
  effect can still take it slightly below zero, and that shows in the overspend report. **Confirm with the
  BA** (change plan, open items).
- A balance **can go below zero**: usage is collected after it happens, so charges keep posting until the
  stop takes effect. That overspend is what we paid Yesim for; it is shown in the overspend report (§8) and
  taken back by the next top-up, since the balance simply starts below zero.
- **Precision:** usage records store `resellerCost` and charges at **10 decimal places**. Wallet balances and
  ledger amounts are stored at **6 decimal places**. Amounts are shown at 2.
- **No refunds.**
- **Two credit transaction types:**
  - **Top-up:** real money received. Either a reseller's **top-up request approved** by admin or finance
    staff (D66: creating and approving are separate permissions in `topup_requests`), or a top-up **recorded
    directly by an admin** (for a reseller or the house wallet). Every top-up generates a **receipt**.
  - **Adjustment:** a correction by an admin, **up or down** (compensation, fixing a mistake). **Reason
    required**, no receipt.
- **Usage charge** ledger rows are written by usage collection (below): **one per wallet per collection
  run**, the sum of that run's charges for the wallet rounded to 6 decimals, with the run linked so the
  reseller can drill down to its records.
- **The ledger is permanent:** `wallet_ledger` rows are never edited or deleted (repository rule plus MySQL
  triggers). Corrections are new rows. Each row stores the amount (+/−), type (`topup`, `adjustment`,
  `usage_charge`), reference, reason or description, and `balance_after`.
- **Credit alert rules (admin):** email (and an in-app notification) when a reseller's credit falls to a
  threshold. A rule is for one reseller or for all. **Each threshold fires once per crossing**: it re-arms
  only after the credit has risen back above it.
- Payment gateways are v2: top-ups are manual in v1. Direct customers pay outside the platform; the retail
  amount is recorded on the order (D52).

**Pricing:**
- **Our cost comes from Yesim on every usage record** (`resellerCost`, EUR).
- **Reseller charge per record** = `resellerCost × (1 + reseller markup % / 100)`, then the reseller's
  **discount** (`× (1 − discount % / 100)`). Discounts are a separate feature: % per reseller, optionally per
  plan; the **most specific wins** (D77). For a plan-level discount, a record's plan is the eSIM's package
  active at `usageDateUtc`; if there is none or there are several, the reseller-level discount applies.
- **House wallet** charge per record = `resellerCost` (no markup, no discount).
- **Markup is per reseller (D76):** new resellers get `default_reseller_markup_percent`; admins only can change
  it; changes are audit-logged and apply to records charged after the save. It replaces the manual process
  of sending Yesim a marked-up price sheet.
- **Every charge line stores** our cost, the markup %, the discount (% and which discount), the final
  charge, and how the cost was found. Admins see the margin; **resellers and assistants see only their
  charge**, never our cost, markup or margin.
- **Cost inside a prepaid package: OPEN** (change plan, item 1). Verify on the live test account that
  `resellerCost` is filled in for usage inside a package (`resellerPrepaidPackageQty` > 0). Until verified:
  when a chargeable record has `resellerCost` = 0 and `quantity` > 0, **fall back** to the price list
  (€/MB of the record's network × quantity in binary MB, D45) and **log that the fallback was used** (on the
  charge line and as an admin alert). If the network has no price either, the record is **not charged 0**: it
  is held for admin review (D75 still applies).
- **Price list (D33, D85):** Yesim's per-MB prices are still **synced from the API**, for the coverage pages,
  the reseller price list download, the cost fallback above, and to **block networks with no data price**
  from our zones (D75). `docs/reference/PriceList.csv` is the layout reference and test fixture.
- Plans mirror Yesim prepaid package templates and have **no fixed price**: what a plan costs depends on the
  networks used. **1 MB = 1,048,576 bytes** (D45). Plan prices are shown as a per-MB range across the zone's
  networks plus a typical (median) price, per viewer (D80). Direct sales use the tenant **retail markup %**
  for the suggested retail amount (D79).
- Only admin creates/edits real plans (Yesim `createPrepaidPackageTemplate` / `modifyPPT*`). Resellers keep
  **reseller plans** on top of an admin plan (own name, own selling price; informational only, D48).

**Usage collection (`usageCollect` job, §7):**
- **Usage source interface.** `UsageSource` returns usage records for a set of eSIMs and UTC days.
  `PerEsimUsageSource` implements it now with one `subscriberUsageOverPeriod` call per eSIM (`subscriberId`).
  A bulk source (CDR files or a bulk API, if Yesim provides one: change plan, item 7) can replace it **without
  touching the wallet logic or the pages**.
- **Every 15 minutes by default** (tenant setting `usage_poll_interval_min`). Poll only eSIMs that have an
  **active package that has started**, plus eSIMs whose last package ended less than
  `usage_poll_after_end_hours` (default **48**) ago, so late records are still collected. Skip stock,
  unused and longer-expired eSIMs.
- **Days asked:** today only; in the first `usage_yesterday_window_min` (default 120) after UTC midnight,
  also yesterday.
- **Back-fill:** when a package is **first seen started**, its eSIM is asked for every day from the
  package's start (at most 7 days back), so usage before `packageSync` noticed the start is not missed.
- **Daily catch-up pass:** once a day the polled eSIMs are asked again for the last `usage_catchup_days`
  (default 2) days, to pick up records Yesim adds late.
- **Parallel calls with a limit** (setting `usage_poll_concurrency`, default 10). Error **100**: back off and
  retry. Error **18**: retry the eSIM later in the run or the next run. Yesim's production rate limit before
  error 100 is **OPEN** (item 5).
- **Each record is charged exactly once.** Unique key: `subscriberId + sessionId + usageDateUtc +
  usageType` (`sessionId` hashed; a missing `sessionId` hashes as the empty string). A record that arrives
  late is charged when it arrives.
- **Updated records:** if a record with a known key comes back with a **larger quantity or cost**, the new
  values are stored and **only the difference is charged** (a new charge line for the difference in our
  cost, at the markup and discount in force now). A record that comes back with only **smaller** values is
  not credited back (no refunds); its stored values and charges stay. **Every change is logged** in
  `usage_record_revisions`, so we can see how often Yesim updates records.
- **Only type 33 (data) is charged by default.** Other types are saved but not charged, behind the settings
  `usage_store_non_data` (default on) and `usage_charge_non_data` (default off). Whether calls/SMS should ever
  be charged is **OPEN** (item 2).
- **Every usage record and every charge line is saved in the tenant database.** All usage and credit pages
  read from our database, **never from Yesim at page-load time**.
- **Posting:** at the end of each run, the run's new charge lines are posted per wallet as **one
  `usage_charge` ledger row** (balance −sum rounded to 6 decimals, `balance_after`, the run linked), in one
  transaction per wallet. Lines that a crash left unposted are posted by the next run.
- A usage webhook (Yesim package threshold) polls that eSIM at once.

**Stopping and restoring service:**
- Every wallet has a **stop threshold** (`wallets.stop_threshold`; null = the tenant setting
  `default_stop_threshold` for reseller wallets, default **€10**, and `house_wallet_stop_threshold` for the
  house wallet, default **€10**). Service **stops when credit falls below it**, not at exactly zero, to
  leave room for usage not yet collected.
- Wallets **close to their threshold** (credit below threshold + `usage_near_threshold_margin`, default
  €10) are polled more often (setting `usage_near_threshold_poll_interval_min`, default 5).
- **To stop:** a background job (`serviceEnforcer`) blocks **all of that wallet's packages that are active
  or not yet started** (a reseller's eSIMs; for the house wallet, our direct-sale eSIMs) with
  `modifySubscriberPrepaidPackageStatus` (`active: false`). It is rate-limited and **resumes after a
  failure**: every package it must block is a row in `service_stop_packages` with its own state. The system
  records **which packages it blocked**. A package sold or started while service is stopped is blocked as
  well.
- **To restore:** when a top-up or adjustment brings credit **above the threshold**, the job **unblocks only
  the packages the system blocked** (started or not). **Packages an admin blocked manually are never
  unblocked** by it (an admin block made while service was stopped wins too).
- **Email alerts and in-app notifications** to the reseller and to admins on stop and on restore.
- An admin report lists every wallet that **went below zero between runs** (§8).

**Assigning a plan: new eSIM or add plan (must be safe and idempotent):**
1. Validate plan (active, zone fully priced, D75), permission, daily limit, sale cap (new eSIM), activation
   option (D27), and the **sale gate** (credit not below the stop threshold, and above zero). Require an `Idempotency-Key` header. Check the Yesim
   write switch before anything else is written.
   **Idempotency rules:**
   - Keys are scoped to the user and expire 24 hours after first use.
   - Same key + same request body: return the original result. That's the order's current state, with the
     original HTTP status.
   - Same key + different body: **422** `IDEMPOTENCY_KEY_REUSED`.
   - Same key while the first request is still in progress: **409** `IDEMPOTENCY_IN_PROGRESS`.
2. In one transaction: sale cap +1 (new eSIM), daily counter +1, create the `orders` row (`pending`). In
   `pool` mode the same transaction reserves a free eSIM from our pool. No money moves.
3. Call supplier `sellEsim` / `addPlan` -> Yesim `affectPackageToSubscriber` with the activation option. For
   a new eSIM the target depends on `SALE_ESIM_SELECTION`:
   - `account` (**default**): `accountForSubs` = the eSIM group new sales draw from (§5, OPEN item 4). Yesim
     picks a free eSIM.
   - `pool`: `subscriber: { subscriberId }` of the eSIM reserved in step 2. **OPEN** (item 3): whether Yesim
     can sell a free, never-used eSIM by `subscriberId` is tested on the live test account. If yes, `pool`
     becomes the way new sales pick their eSIM, so verification works the same way as for add plan. If no,
     `account` stays and verification compares that group's eSIMs.

   Add plan always targets the eSIM's own `subscriberId`.
4. Success -> save eSIM + package rows, order `completed`. If the seller's service was stopped meanwhile,
   the new package is blocked at once by `serviceEnforcer`. Return ICCID, activation code, SM-DP+ address, LPA string
   and a QR image (generated by us from `urlQrCode`).
5. Definite failure (§5: any Yesim error answer except 18, or a network error before sending) -> order
   `failed`, sale cap −1. Nothing was charged.
6. No answer or error 18 -> order `needs_check`; never retry blindly; a reconcile job/admin action checks Yesim and
   completes the order or fails it. Matching always uses the package's **assignment time** (`tsassigned`),
   never its activation time. The **order window** starts at `order.created_at − RECONCILE_CLOCK_SKEW_MIN`
   (default 5 minutes) and ends at `order.created_at + RECONCILE_MATCH_WINDOW_MIN`. A package **matches** an
   order when it is on the order's eSIM, has the ordered templateId, has `tsassigned` inside the order
   window, and is not already linked to another order.
   - **Add plan and `pool` sales** (subscriber known): reconcile reads that subscriber's packages with
     V1 `listSubscriberPrepaidPackages` (D97).
     - A match completes the order.
     - If there is still no match after `RECONCILE_GIVE_UP_MIN` (default 60), the order is failed
       automatically. **Immediately before**, Yesim is queried again, and it happens only if that fresh
       read also has no match.
   - **`account` sales:** reconcile first tries to **auto-match**. It lists the group's eSIMs and looks for
     ones that are AFFECTED in Yesim but not in our `esims` table and hold a package that matches the order.
     - Exactly one candidate, and that candidate matches no other waiting order: auto-resolve.
     - Zero or several: an admin resolves by entering the ICCID, which is verified against Yesim first.
     - Account-mode sales are **never failed automatically**.

**eSIM pool (`pool` mode):** our own table of free eSIMs, synced from Yesim (`listSubscriber` by
`accountId`, `sim.status` FREE). A sale reserves one with `SELECT ... FOR UPDATE SKIP LOCKED` and sells to
that specific subscriber.

**eSIMs and plans:**
- An eSIM can have **many plans** (D26).
- **Status (D29, D57, D58):**
  - Resellers (and assistants with `esims:manage`) **suspend / reactivate** their own eSIMs. A suspension
    records who made it: resellers can reactivate **only their own** suspensions, and admin suspensions are
    lifted only by admin/staff.
  - Admins can set the other statuses (`modifySubscriberStatus`), including **END_OF_LIFE**, which needs a
    **typed confirmation** and a reason. **Only Yesim can reverse END_OF_LIFE.**
- **Extend expiry, change package limits, block/unblock a package:** admin/staff only (staff need
  `esims:manage`), with a required `reason` saved in the audit log (D3). A manual block is recorded on the
  package (`admin_blocked`), so a service restore never lifts it. Resellers get more data by **adding a
  plan**.
- `cleanSubscriberAllPackages` and `deleteSubscriberPackage` are admin-only with `confirm: true`.
- **PIN/PUK and manual install details** (SM-DP+ address, activation code, LPA string) are shown to resellers
  and assistants with **eSIM view** permission, for eSIMs in their scope (D28). PIN/PUK are **read live from
  Yesim** when requested, **never stored**, and **every view is audit-logged** (D56).

**Invoices and documents:**
- Document types:
  - **Invoice** (`INV`): a usage invoice per wallet and period, based on the usage charge lines.
  - **Receipt** (`RCP`): issued for every **top-up** (approved request or recorded by an admin); references
    the top-up. Adjustments get no receipt.
  - **Statement** (`STM`): monthly per wallet: opening balance, top-ups, adjustments, usage charges (per day,
    with the per-eSIM lines), closing balance. Tax wording is a configurable tenant setting (D88).
  - **Credit note** (`CRN`): references the document it corrects. Corrections only; there are no refunds.
- Every issued document gets a **sequential number per tenant and per document type**, e.g.
  `INV-2026-000123` or `RCP-2026-000045`. The number is generated inside the issuing transaction from a locked
  counter row, so numbers are never skipped or duplicated.
- Issued documents are **immutable**. Corrections are made by issuing a new document (a credit note) that
  references the original.
- Tax/VAT wording will be confirmed with our accountant before Phase 5.

**Coverage (D30):** zones, countries and operators are synced from Yesim (`listDetailedLocationZone`,
`listLocationZoneElement`) into our tables. Endpoints serve a **flat, filterable country list** (search by
name/ISO, filter by zone or plan; **no continent grouping**), a country's operators + plans available there +
zones containing it, and a plan's country list.

**Yesim connection page:** shows connection health and config (never the token), the house wallet balance
next to the **live Yesim balance** (`getResellerInfo`), and **every Yesim account (eSIM group)** with its
`packageOnly` flag, eSIM counts and last sync, **warning on each group where `packageOnly` is false**.

## 7. Sync jobs and webhooks

Jobs (`@nestjs/schedule`, run **tenant by tenant** (D22), each with a lock so it never runs twice in
parallel, each logs a run record):
- `catalogSync`: daily: templates -> `plans`, zones/countries/operators.
- `yesimAccountSync`: daily and on demand: `listResellerAccount` -> `yesim_accounts` (eSIM groups, name,
  `packageOnly`); alert `yesim_account_not_package_only` for each group where it is false.
- `priceListSync`: daily and on demand (D85): Yesim €/MB per network; new version only when changed.
- `inventorySync`: hourly: `esimStatusPerAccount` -> `inventory_snapshots` per group; low-stock alert.
- `poolSync` (`pool` mode only): daily, and on demand when the pool runs low: `listSubscriber` by `accountId`
  -> `esim_pool` (add new FREE eSIMs, retire ones no longer FREE).
- `packageSync`: every few hours, and after every sale: activation/expiry/state on `esim_packages`. It is
  what tells `usageCollect` which eSIMs have a started, active package.
- **`usageCollect`**: every `usage_poll_interval_min` (default 15), plus a pass every
  `usage_near_threshold_poll_interval_min` (default 5) for eSIMs of wallets close to their stop threshold,
  back-fills for packages first seen started, and one daily catch-up pass. Reads usage through the
  `UsageSource`, saves records, prices and charges new ones and the increase on updated ones, posts one
  ledger row per wallet, then evaluates credit alert rules and stop thresholds (§6). Each run is a
  `usage_collection_runs` row (eSIMs polled, records new/unchanged/revised, charged, errors).
- **`serviceEnforcer`**: every minute and on demand (after a run that stops someone, after any top-up or
  adjustment): works through `service_stop_packages`, blocking or unblocking at Yesim within its own rate
  limit, resuming where it stopped.
- `billingVerify`: daily: wallet balance = Σ ledger; every chargeable record's charged cost equals its
  stored cost (sum of its charge lines); every posted line belongs to one ledger row whose amount is the
  sum of its lines rounded to 6 decimals; system blocks match Yesim; the sale cap. Alerts on any
  difference.
- `supplierBalanceSnapshot`: daily: live Yesim balance for reconciliation (§8).
- `housekeeping`: daily: deletes **only temporary data** (expired idempotency keys, used/expired reset tokens
  and 2FA/passkey challenges, Yesim API logs older than the retention, default 90 days). **Never** ledger,
  usage records, charge lines, audit logs, orders, documents or webhook events (D40).
- `reconcileOrders`: every 10 min: resolve `needs_check` orders (§6, step 6).

Webhooks (Yesim -> us), under `/webhooks/yesim/:tenantId/:secret/...` (each tenant's own secret, stored as a
hash, compared in constant time). They skip the Origin check and get a high rate limit, so Yesim's retries are
never throttled (D39). An optional allow-list of Yesim's webhook IPs stays (D62):
- `POST .../usage`: package usage threshold -> store raw event, poll that eSIM's usage now, trigger alert
  rules.
- `POST .../esim-status`: ES2+ status -> store raw event, update eSIM install status.
- Always store the raw payload in `webhook_events` first, make handling idempotent, reply exactly
  `{"result":{"code":0,"msg":"OK"}}` (or code > 0 with a message on failure).

## 8. Dashboard and reports

All read from our DB (never live Yesim calls), all scoped by `ScopeService`, all accept
`from`, `to`, `granularity=day|month|year`, and `unit=MB|GB|TB` where relevant:
- daily usage, monthly usage, eSIM status breakdown (active/suspended/expired/in stock),
  plan types sold, transactions over time, top 10 eSIMs by usage, usage by country,
  revenue & profit (admin only, `profit_reports`: reseller charges vs Yesim cost), wallet balances, resellers
  stopped or close to their threshold, house wallet with its low-balance warning (admin only).
- **Credit usage page (resellers and their assistants):** the charges against their credit per eSIM, per
  day, per country and network: MB used and charge in EUR. Filters (period, eSIM/ICCID, country, network),
  grouping, and **CSV export**. Only their own charge, never our cost.
- **Admin credit usage view:** the same data for every reseller (and the house wallet), plus **our cost,
  markup, discount and margin**, with a reseller filter.
- **Wallet transaction list:** top-ups, adjustments and usage charges. Usage is **grouped per run or per
  day**, expandable to the charge lines (records). CSV export.
- **Overspend report (admin):** every wallet (resellers and the house wallet) that went **below zero**
  between runs: when, how far, and the run, read from usage ledger rows whose `balance_after` is negative.
- **Record revisions (admin):** how often Yesim updated a record after we first stored it, from
  `usage_record_revisions`.
- **Yesim cost tracking (D64, admin only):** from the charge lines' cost. Reports:
  - Yesim cost per period (day/month/year), per eSIM, reseller and country;
  - profit = reseller charges − Yesim cost;
  - **reconciliation**: the live Yesim balance (`getResellerInfo`) next to the balance our records imply
    (opening + payments to Yesim − Σ `resellerCost` of every collected record), with the difference
    highlighted.

  Shown on the finance/dashboard pages and the Yesim connection page.
- Per-eSIM usage history endpoint with the same filters. **Usage export in CSV and PDF** (D31); transactions
  export in CSV.

## 9. Database (propose first, then build)

Two schemas (D22): the **platform** database ([docs/schema-platform.md](docs/schema-platform.md)) and one
**tenant** database per tenant ([docs/schema-tenant.md](docs/schema-tenant.md)). No foreign keys across
databases. This update changes the **tenant** schema only (change plan §3).

Platform tables: `tenants, tenant_databases, tenant_supplier_connections, platform_users, auth_challenges,
login_identifiers, permission_modules, tenant_features, role_envelopes, tenant_migration_runs/results,
platform_audit_logs`.

Tenant tables: `tenant, users, staff_roles, staff_role_permissions, user_permissions, webauthn_credentials,
reseller_profiles, customers, password_resets, wallets, wallet_ledger, topup_requests, discounts, plans,
price_syncs, price_sync_rows, price_list_versions, price_list_rates, reseller_plans, zones, countries,
operators, zone_operators, yesim_accounts, esims, esim_packages, esim_pool, orders, usage_collection_runs,
usage_records, usage_record_revisions, usage_charge_lines, usage_daily, service_stops, service_stop_packages, credit_alert_rules,
credit_alert_states, supplier_balance_entries, supplier_balance_snapshots, inventory_snapshots, alert_rules,
alerts, invoices, invoice_items, notifications, settings, audit_logs, webhook_events, yesim_api_logs,
job_runs`. Removed: `wallet_holds`, `usage_charges`, `usage_daily_country`.

`esims` stores our mirror of Yesim data: `yesim_subscriber_id`, `yesim_esim_id`, `iccid`, `activation_code`,
`smdp_server`, `lpa_string`, `install_status`, `status`, plus ownership: `tenant_id`, `reseller_id`,
`customer_id`. Unique indexes on Yesim IDs. Index everything used by dashboard filters (`tenant_id`,
`reseller_id`, dates).

## 10. Security

- Hosting is **deferred** (D89): v1 development runs fully locally (MySQL 8.0 in Docker, backend and frontend
  local). Once hosted: frontend on `app.<domain>`, API on `api.<domain>` (same site). The session cookie is
  `SameSite=Strict`, and state-changing requests must carry an allowed `Origin`.
- Our own API is public over HTTPS once hosted (the whitelisted office IP is only for reaching Yesim, D100), so harden it: helmet, strict CORS, rate limits, httpOnly cookies,
  input validation on every endpoint, parameterised SQL only, generic auth error messages.
- **Yesim tokens** are stored per tenant in the platform DB, encrypted at rest (AES-256-GCM) with the key only in
  the server environment. Never returned by any API or logged; only `YesimClient` decrypts them (D44).
- **PIN/PUK and manual install details** are returned only to users with eSIM view permission on that eSIM
  (D28), and are never logged or written to audit rows.
- Tenant isolation: write tests proving a user of tenant A, or reseller A, can never read or change data of
  tenant B or reseller B: for every resource. Also prove that a user of tenant A can never get a database
  connection to tenant B (D22).
- **2FA (D32, D59–D61):**
  - **TOTP** is built with authentication in Phase 1, with one-time recovery codes given at enrolment.
  - **Passkeys** come in a later phase, before go-live. They can replace password + 2FA at login; every
    account keeps a password for recovery.
  - The **required** rule is enforced **from go-live** for **every account** (D86).
  - Another admin can reset a user's 2FA (reason, audit-logged). If the only admin is locked out, the
    platform owner resets it through an ops script, also logged.
- IP whitelisting for **user** access is **v2** (D34). The optional allow-list of Yesim's webhook IPs stays
  (D62).
- Cross-tenant or system access (jobs, the login-directory lookup, platform-owner work) uses an explicit,
  logged bypass; the tenant filter stays as a second layer (D41).

## 11. Out of scope for v1 (design so they can be added later)

**v2 (D34, D68):** user IP whitelisting, reseller API (public API keys), payment gateways (Stripe, PayPal,
NOWPayments), **tenant-level funding** (charging future tenants a platform fee or per MB; not designed now).

Also later: Cloudflare, white-label custom domains and branding, platform-owner tenant management UI,
ML-based usage anomaly detection, end-customer self-service portal, multi-currency / exchange rates.

## 12. Phases (each ends with a review checkpoint)

The task list per phase is [docs/TASKS.md](docs/TASKS.md).

**Phase 0: Plan (no code).** `docs/CONVENTIONS.md`, `docs/decisions.md`, `docs/architecture.md`,
`docs/schema-platform.md`, `docs/schema-tenant.md`, `docs/permissions.md`, `docs/endpoints.md`,
`docs/billing.md`, `docs/live-test-plan.md`, `docs/open-questions.md`, `docs/TASKS.md`, and
`scripts/yesim-smoke.ts` (`npm run yesim:smoke`, read-only smoke test, the first thing run when credentials arrive).

**Phase 1: Foundation.** Runs fully locally (D89). **Starts with verification (D43):** run the migrations,
triggers and raw queries on MySQL 8.0 in Docker (`docker-compose`), plus an integration test running parallel holds/charges on one wallet. Then: NestJS
project skeleton, validated config, Prisma setup (platform + tenant schemas),
platform database, `TenantConnectionManager`, login directory, tenant provisioning script, tenant migration
runner, permission catalogue sync, migrations, seed (tenant 1 via provisioning), `/health`, exception filter,
auth (login/logout/me/change password/forgot+reset, **TOTP 2FA with recovery codes**; the "required" rule is
switched on at go-live), users, staff roles, guards (RBA + ABA envelopes), ScopeService, resellers, assistants (with
permission toggles), username change rule, audit log. Tests incl. tenant and connection isolation.

**Phase 2: Yesim + catalogue.** `YesimClient` (+ logs, error mapping incl. the nginx 403, write switch,
per-tenant limiter with back-off on error 100), supplier layer, Yesim connection check endpoint,
`yesimAccountSync` (eSIM groups + `packageOnly` warning), `catalogSync`, plans (admin), **price list sync from
the API + current price list**, reseller plans, discounts, coverage endpoints (flat country list).

**Phase 3: Money + selling + eSIMs.** Wallets (incl. house wallet), permanent ledger, **top-ups** (approved
requests and admin-recorded, with receipts from Phase 5) and **adjustments** (reason required), the **sale
gate** (credit > 0), orders and the new-eSIM / add-plan flow (activation options, both
`SALE_ESIM_SELECTION` modes, sale group per reseller with tenant default, `esim_pool` + `poolSync`, the new
sale-outcome rule, auto-match reconcile), eSIM list/detail/actions (status rules, manual package block
recorded as `admin_blocked`, PIN/PUK + install details), inventory + `inventorySync`, `packageSync`,
`reconcileOrders`, customers.

**Phase 4: Usage + billing + dashboard.** Webhooks, **`UsageSource` + `PerEsimUsageSource`,
`usageCollect`** (records, exactly-once charging, charge lines, per-run ledger posting, near-threshold
polling), **stop thresholds + `serviceEnforcer`** (block/unblock, resumable), credit alert rules,
`billingVerify`, usage and credit-usage endpoints (reseller and admin views, CSV), wallet transaction list
grouped per run/day, overspend report, all dashboard endpoints, CSV + PDF usage export, **Yesim cost
tracking, profit and reconciliation** (D64).

**Phase 5: Alerts, invoices, notifications.** Alert rules (incl. auto-suspend), email notifications,
invoices + PDF (per the documents rules above), **passkeys** (before go-live, D60). Final pass: README with setup/run/test instructions.

## 13. Decision log

Moved to **[docs/decisions.md](docs/decisions.md)** (D1–D110, with status and what each replaces).
