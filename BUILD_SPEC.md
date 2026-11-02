# eSIM Management Platform: Backend Build Spec (v1)

This document specifies the backend of a multi-tenant eSIM management platform, built from scratch in this
repository. Work is split into the phases in section 12. **Each phase ends with a review checkpoint: summarise
what was built and any assumptions made, then pause until the phase is approved.** Phases are done in order.

Decisions are worked into the sections below. The decision log, with each decision's status and what it
replaces, is **[docs/decisions.md](docs/decisions.md)**; it wins over this file if the two ever disagree.
Read [docs/CONVENTIONS.md](docs/CONVENTIONS.md) and docs/decisions.md before any work.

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
- **Locking (D42):** balance and counter changes are single conditional updates inside the transaction
  (`UPDATE ... WHERE id = ? AND available >= X`, then check exactly one row changed), never read-then-write. So
  the wallet `SELECT ... FOR UPDATE` above is not needed; runtime raw SQL is left for heavy reports and the
  pool's `SKIP LOCKED`.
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
  every wallet, plan and order (and ledger row, hold, usage charge, price list, top-up request, invoice), so multi-currency can
  be added later.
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
    discounts, coverage, esims, orders, wallets, topup-requests, inventory, usage, dashboard,
    alerts, notifications, invoices, settings, audit-log, webhooks, yesim-admin, health
  suppliers/
    supplier.interface.ts business-level supplier contract
    yesim/                YesimClient (the ONLY code that calls Yesim), YesimSupplier, errors.ts
  jobs/                   catalogSync, inventorySync, usageSync, packageSync, reconcileOrders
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

- Not REST: **one URL**, always `POST`, JSON body whose **first key is the command name**:
  `{ "affectPackageToSubscriber": { ... } }`. Some commands take a plain number instead of an object.
- Auth: `?token=` query param. Our source IP must be whitelisted by Yesim (error 9 otherwise). Today that's
  our **office network's** IP, so every call to Yesim runs from the office; automated tests never call Yesim (D90, D100).
- The exact URL path is **not confirmed**: base URL and paths are configuration (per tenant, D22).
- Every answer has `status.code` (0 = OK). Map all error codes from the docs to a `YesimError` with a clear
  message.
- **Unknown outcome:**
  - **New-eSIM sales and add plan** (`affectPackageToSubscriber`): the order is **failed** (and its hold
    released, section 6) only when the request clearly was not processed. That means one of two things:
    - Yesim answered with code **1, 2, 6, 8, 9, 10, 11, 12, 14, 17 or 100**.
    - A network error shows the request could not have reached Yesim: **ECONNREFUSED, ENOTFOUND, EAI_AGAIN,
      UND_ERR_CONNECT_TIMEOUT** (the connection was never established), or a **TLS certificate-verification
      error** (raised in the handshake, before the request body was sent).

    Every other result is an **unknown outcome** (`needs_check`; the hold stays until reconcile decides). That
    covers codes 3, 7 and 18, any other or unrecognised code, timeouts after sending, ECONNRESET, "socket hang
    up", and any unknown error. Both lists are kept in one file (`src/suppliers/yesim/errors.ts`).
  - **All other commands:** code 18 (TIMEOUT) and network timeouts are unknown outcomes. Every other non-zero
    code is a failure.
- **V1 only** (D97): `listSubscriberPrepaidPackages` uses V1 (no recurring plans in v1); `moveSubscriberRangeToAccount`
  isn't used. One endpoint setting, `YESIM_URL`, plus `YESIM_TOKEN`; everything else is discovered (D98).
- Docs inconsistencies to handle: `listSubscriber` uses `imsiPrefix`/`iccidPrefix`/`msisdnPrefix` in
  examples but `imsi`/`iccid`/`msisdn` in the table: make the field names configurable in one place.
  `getSimProviderStatus` takes the **eSIM id**, not the subscriber id.
- `subscriberUsageOverPeriod` allows max 7 days per request.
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
  - When reached, new sales return **503 `SALE_CAP_REACHED`** with a clear message, before anything is
    held. Production sets `YESIM_MAX_TOTAL_SALES=unlimited` explicitly.
- **Automated tests never touch any real Yesim account**, test or production. The client is mocked in every
  test, and it refuses to send under `NODE_ENV=test`.
- **Live testing is manual,** following `docs/live-test-plan.md`. The first step is always
  `npm run yesim:smoke`, which sends only read commands and refuses any write.
- Resellers do NOT exist in Yesim; ownership of each eSIM is tracked only in our `esims` table. There is **no
  stock-moving endpoint** in v1: `moveSubscriberRangeToAccount` isn't used (D97).

## 6. Business rules

**Billing (D24, D25; full design in [docs/billing.md](docs/billing.md)):**
- Resellers are charged **per MB used, after usage**. Yesim also charges us per MB after usage.
- When a plan is assigned (new eSIM or add plan), a **hold** for the plan's **maximum cost** is placed on the
  buyer's wallet. Usage is charged **from the hold**. The **remainder is released** when the plan ends.
- Plans **can be ordered at zero balance** and wait until the wallet covers the hold (D46):
  - **Add plan:** the plan is **not created at Yesim yet**. It's kept as "awaiting funds" and created at Yesim
    when funded, so there's no usable gap and its validity clock starts only once it exists.
  - **New eSIM:** Yesim must be called to get the eSIM and QR. Only the **first use** activation option is
    allowed; the plan is assigned and **blocked at once**.
  - **Funded** sales can use all three activation options.
  - Waiting plans are funded **oldest first, skipping ahead to the next that fits** (the oldest keeps its
    place; D50, default awaiting BA).
  - Unfunded plans are **cancelled automatically after 30 days** (configurable; admins notified; a blocked,
    never-used plan is deleted at Yesim) (D53, default awaiting BA).
- **Overshoot (D47):** the hold covers the plan's full data, so overshoot comes only from rounding or a price
  change. Charge what the wallet can cover. The rest becomes an **outstanding amount**, deducted first from
  the next top-up; new plans are blocked while it's outstanding, and admins are alerted.
- **No refunds.** A failed or unclear sale only **releases its hold**: nothing was charged.
- The **house wallet** (each tenant's wallet for its own direct sales, at our Yesim cost per MB) follows the
  same rules and **can never go negative**. No wallet can go negative. It's funded by admin credits (manual,
  audit-logged; D51, default awaiting BA).
- **Direct customers** pay outside the platform in v1; the retail amount charged is recorded on the order
  (D52, default awaiting BA).
- Usage is synced **frequently** (about every 15 minutes). Ledger usage charges are **grouped** per assigned
  plan per UTC day.
- `wallet_ledger` is append-only: amount (+/-), type (`topup`, `usage_charge`, `adjustment`, `deposit`),
  reference, and `balance_after`. Never update or delete ledger rows. Balance changes are single conditional
  updates inside a DB transaction (D42). Holds are reservations, not ledger rows.
- **Wallet top-ups** (D26: "top-up" always means the wallet) are manual in v1: a reseller (or assistant)
  creates a top-up request, an admin or staff member approves -> ledger credit, outstanding amount recovered
  first, then waiting plans are funded oldest first. Creating and approving are separate permissions in one
  module (D66). No payment gateway (v2).
- A funded waiting plan held back by the daily sale limit stays waiting until the next UTC day, and admins are
  alerted (D63).

**Pricing:**
- A **plan** mirrors a Yesim prepaid package template. It has **no fixed price**: usage is charged per MB at
  the price of the **network** used (D78). **1 MB = 1,048,576 bytes** (D45).
- **Price per MB (D78):**
  - **reseller price** for a network = Yesim €/MB × (1 + reseller markup %) × (1 − applicable discount %);
  - **direct sales** use a tenant-level **retail markup %** (D79).
- **Markup is per reseller (D76):**
  - new resellers get the default markup % from tenant settings;
  - admins (only) can change each reseller's markup;
  - changes are audit-logged and apply from the moment they're saved.
- **Discounts (D77):** a separate feature on top of the markup: % per reseller, optionally per plan; the most
  specific wins.
- **Holds (D72, D73):**
  - default hold = plan data × the highest reseller price among the networks in the plan's zone;
  - admins can set a per-plan hold override;
  - when charged cost reaches the hold, the plan is blocked and unblocks automatically when the wallet can
    fund a new hold; any excess becomes outstanding.
- **Plan prices are shown** as a range across the zone's networks plus a typical (median) price, per viewer
  (D80). The admin plan form shows the calculated hold and warns when the zone mixes very different prices
  (D74).
- **Networks without a data price are blocked (D75):**
  - zones for our plans exclude them (`createLocationZone` with the remaining TADIGs);
  - usage on such a network is never charged 0: admins are alerted and it's flagged for review.
- **Price list (D33, D85):** prices (€/MB per network) are maintained by Yesim and **synced from the API**;
  each reseller can download their own price list. `docs/reference/PriceList.csv` is the layout reference and
  test fixture.
- **Estimated charges (D82, D83):** usage metered every ~15 minutes is shown as **estimated** (zone's highest
  price) until the nightly per-network re-pricing makes it final. A late Yesim report keeps the day estimated
  (admins alerted after 2 days); after 7 days it's finalised at the zone's highest price and can be re-priced
  later by an admin.
- Only admin creates/edits real plans (these call Yesim `createPrepaidPackageTemplate` / `modifyPPT*`).
- Resellers keep **reseller plans** on top of an admin plan (own name, own selling price to their customers;
  informational only, not used in our billing; D48, confirmed by the BA as PC-04).
- Resellers never see Yesim's cost or any markup; they see only their own final prices.

**Assigning a plan: new eSIM or add plan (must be safe and idempotent):**
1. Validate plan, rate, permission, daily limit, sale cap (new eSIM) and the activation option. Require an
   `Idempotency-Key` header. Check the Yesim write switch **before** placing any hold.
   **Idempotency rules:**
   - Keys are scoped to the user and expire 24 hours after first use.
   - Same key + same request body: return the original result. That's the order's current state, with the
     original HTTP status.
   - Same key + different body: **422** `IDEMPOTENCY_KEY_REUSED`.
   - Same key while the first request is still in progress: **409** `IDEMPOTENCY_IN_PROGRESS`.
2. In one transaction: create the `orders` row and the **hold**, active if a conditional update can reserve
   it from the available balance, otherwise waiting (section above). An unfunded add plan stops here as
   "awaiting funds". In `pool` mode the same transaction reserves a free eSIM from our pool.
3. Call supplier `sellEsim` / `addPlan` -> Yesim `affectPackageToSubscriber` with the activation option. For
   a new eSIM the target depends on `SALE_ESIM_SELECTION`:
   - `account` (**default**): `accountForSubs` = the tenant's Yesim account. Yesim picks a free eSIM.
   - `pool`: `subscriber: { subscriberId }` of the eSIM reserved in step 2. Only enable `pool` after
     `affectPackageToSubscriber` with the subscriberId of an unsold (Free) eSIM has been verified on the
     **Yesim live test account**.

   Add plan always targets the eSIM's own `subscriberId`.
4. Success -> save eSIM + package rows, order `completed`; if the hold is waiting, block the package. Return
   ICCID, activation code, SM-DP+ address, LPA string and a QR image (generated by us from `urlQrCode`), plus
   whether the plan is funded or waiting.
5. Definite failure (section 5) -> order `failed`, **hold released**.
6. Unknown outcome -> order `needs_check`; never retry blindly; a reconcile job/admin action checks Yesim and
   completes the order or fails it (releasing the hold). Matching always uses the package's **assignment
   time** (`tsassigned`), never its activation time. The **order window** starts at
   `order.created_at − RECONCILE_CLOCK_SKEW_MIN` (default 5 minutes, for clock skew between our servers and
   Yesim) and ends at `order.created_at + RECONCILE_MATCH_WINDOW_MIN`. A package **matches** an order when it
   is on the order's eSIM, has the ordered templateId, has `tsassigned` inside the order window, and is not
   already linked to another order.
   - **Add plan and `pool` sales** (subscriber known): reconcile reads that subscriber's packages.
     - A match completes the order.
     - If there is still no match after `RECONCILE_GIVE_UP_MIN` (default 60), the order is failed and its hold
       released automatically. **Immediately before**, Yesim is queried again, and it happens only if that
       fresh read also has no match.
   - **`account` sales:** reconcile first tries to **auto-match**. It lists the account's eSIMs and looks for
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
  `esims:manage`), with a required `reason` saved in the audit log (D3). A limit increase needs funds for the
  larger hold. Resellers get more data by **adding a plan**.
- `cleanSubscriberAllPackages` and `deleteSubscriberPackage` are admin-only with `confirm: true`; they end the
  affected plans (remaining holds released).
- **PIN/PUK and manual install details** (SM-DP+ address, activation code, LPA string) are shown to resellers
  and assistants with **eSIM view** permission, for eSIMs in their scope (D28). PIN/PUK are **read live from
  Yesim** when requested, **never stored**, and **every view is audit-logged** (D56).

**Invoices and documents:**
- Document types:
  - **Invoice** (`INV`): a usage invoice per wallet and period, based on the **per-MB usage charges** (per
    plan per day, D88; docs/billing.md §17).
  - **Receipt** (`RCP`): issued when a wallet top-up request is approved; references the top-up.
  - **Statement** (`STM`): monthly per wallet, built around **per-plan daily usage charges** (opening
    balance, top-ups, usage charges, outstanding recovered, adjustments, closing balance; holds as a memo).
    Tax wording is a configurable tenant setting (D88).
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

**Yesim connection page:** shows connection health and config (never the token). It also shows the tenant's
house wallet (balance, reserved, available) next to the **live Yesim reseller balance** (`getResellerInfo`).

## 7. Sync jobs and webhooks

Jobs (`@nestjs/schedule`, run **tenant by tenant** (D22), each with a lock so it never runs twice in
parallel, each logs a run record):
- `catalogSync`: daily: templates -> `plans`, zones/countries/operators.
- `inventorySync`: hourly: `esimStatusPerAccount` -> `inventory_snapshots`; low-stock alert.
- `poolSync` (`pool` mode only): daily, and on demand when the pool runs low: `listSubscriber` by `accountId`
  -> `esim_pool` (add new FREE eSIMs, retire ones no longer FREE).
- `usageMeter` (D25): **every 15 minutes**: V2 `listSubscriberPrepaidPackages` for eSIMs with billable plans
  -> package used bytes -> usage charges accrued against each hold; detects plan ends (expired, depleted,
  deleted) and settles them.
- `usagePosting`: daily: posts each plan's previous-day usage charge as one ledger row.
- `fundingQueue`: every 5 minutes: funds waiting plans oldest first and drives block/unblock at Yesim.
- `waitingPlanExpiry`: daily: cancels plans waiting for funds longer than the configured period (D53).
- `billingVerify`: daily: recomputes balances, reserved, available and outstanding amounts and the sale cap,
  and alerts on any difference.
- `housekeeping`: daily: deletes **only temporary data** (expired idempotency keys, used/expired reset tokens
  and 2FA/passkey challenges, Yesim API logs older than the retention, default 90 days). **Never** ledger,
  holds, usage charges, audit logs, orders, documents or webhook events (D40).
- `usageSync`: daily: for every eSIM with an active or recently ended plan, call `subscriberUsageOverPeriod` for
  yesterday -> `usage_daily` (bytes, per country, Yesim cost) for reports. Usage by country counts **data
  only** (usage type 33) when Yesim splits country usage by type. If it doesn't, the mixed per-country
  quantity is stored and flagged. Must respect rate limits (configurable concurrency + delay), resume where it
  stopped, and support backfilling a date range.
- `packageSync`: every few hours: full refresh of activation/expiry on `esim_packages` for eSIMs not covered by
  `usageMeter`.
- `reconcileOrders`: every 10 min: resolve `needs_check` orders (section 6, step 6).

Webhooks (Yesim -> us), under `/webhooks/yesim/:tenantId/:secret/...` (each tenant's own secret, stored as a
hash, compared in constant time). They skip the Origin check and get a high rate limit, so Yesim's retries are
never throttled (D39). An optional allow-list of Yesim's webhook IPs stays (D62):
- `POST .../usage`: package usage threshold -> store raw event, meter that eSIM now, trigger alert rules.
- `POST .../esim-status`: ES2+ status -> store raw event, update eSIM install status.
- Always store the raw payload in `webhook_events` first, make handling idempotent, reply exactly
  `{"result":{"code":0,"msg":"OK"}}` (or code > 0 with a message on failure).

## 8. Dashboard and reports

All read from our DB (never live Yesim calls), all scoped by `ScopeService`, all accept
`from`, `to`, `granularity=day|month|year`, and `unit=MB|GB|TB` where relevant:
- daily usage, monthly usage, eSIM status breakdown (active/suspended/expired/in stock),
  plan types sold, transactions over time, top 10 eSIMs by usage, usage by country,
  revenue & profit (admin only, `profit_reports`: reseller charges vs Yesim cost), wallet balance / reserved / available,
  waiting (blocked) plans, house wallet with its low-balance warning (admin only).
- **Yesim cost tracking (D64, admin only):** every usage charge records our per-MB price and Yesim's per-MB
  cost. Reports:
  - Yesim cost per period (day/month/year), per eSIM, reseller and country;
  - profit = reseller charges − Yesim cost;
  - **reconciliation**: the live Yesim balance (`getResellerInfo`) next to the balance our records imply
    (opening + payments to Yesim − Yesim cost), with the difference highlighted.

  Shown on the finance/dashboard pages and the Yesim connection page.
- Per-eSIM usage history endpoint with the same filters. **Usage export in CSV and PDF** (D31); transactions
  export in CSV.

## 9. Database (propose first, then build)

Two schemas (D22): the **platform** database ([docs/schema-platform.md](docs/schema-platform.md)) and one
**tenant** database per tenant ([docs/schema-tenant.md](docs/schema-tenant.md)). No foreign keys across
databases.

Platform tables: `tenants, tenant_databases, tenant_supplier_connections, platform_users, auth_challenges,
login_identifiers, permission_modules, tenant_features, role_envelopes, tenant_migration_runs/results,
platform_audit_logs`.

Tenant tables: `tenant, users, staff_roles, staff_role_permissions, user_permissions, webauthn_credentials,
reseller_profiles, customers, password_resets, wallets, wallet_ledger, wallet_holds, usage_charges,
topup_requests, discounts, plans, price_imports, price_list_versions, price_list_rates, reseller_plans, zones,
countries, operators, zone_operators, esims, esim_packages, esim_pool, orders, usage_daily,
inventory_snapshots, alert_rules, alerts, invoices, invoice_items, notifications, settings, audit_logs,
webhook_events, yesim_api_logs, job_runs`.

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

**Phase 2: Yesim + catalogue.** `YesimClient` (+ logs, error mapping, write switch), supplier layer, Yesim
connection check endpoint, `catalogSync`, plans (admin), **price list sync from the API + current price list**,
reseller plans, discounts, coverage endpoints (flat country list).

**Phase 3: Money + selling + eSIMs.** Wallets (incl. house wallet), ledger, **holds**, wallet top-up
requests, **funding queue + block/unblock enforcer**, orders and the new-eSIM / add-plan flow (activation
options, both `SALE_ESIM_SELECTION` modes, `esim_pool` + `poolSync`, auto-match reconcile), eSIM
list/detail/actions (status rules, PIN/PUK + install details), inventory + `inventorySync`,
`reconcileOrders`, customers.

**Phase 4: Usage + billing + dashboard.** Webhooks, **`usageMeter` (15 min) + usage charges + `usagePosting` +
`billingVerify`**, `usageSync`, `packageSync`, usage endpoints, all dashboard endpoints, CSV + PDF usage
export, **Yesim cost tracking, profit and reconciliation** (D64).

**Phase 5: Alerts, invoices, notifications.** Alert rules (incl. auto-suspend), email notifications,
invoices + PDF (per the documents rules above), **passkeys** (before go-live, D60). Final pass: README with setup/run/test instructions.

## 13. Decision log

Moved to **[docs/decisions.md](docs/decisions.md)** (D1–D92, with status and what each replaces).
