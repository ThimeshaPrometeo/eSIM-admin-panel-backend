# Decisions

**The one decision log for this project.** Read it together with [CONVENTIONS.md](CONVENTIONS.md) before
any work. When a decision changes, add a new row and update the old row's status: never edit a decision's
text after the fact.

- **Status:**
  - `active`: in force.
  - `default, awaiting BA`: approved by the supervisor as the working default (D63), in force until the
    business analyst confirms or changes it. Build it so it's easy to change (one setting or one service).
  - `active, amended`: in force, but part of it is changed by the decision in "Amended / superseded by".
  - `superseded`: no longer in force; the replacing decision is named.
- **Replaces:** what the decision overrode when it was taken (an open question, an earlier decision, or a
  spec rule).
- Questions still waiting for an answer are in [open-questions.md](open-questions.md), not here.

## Decisions

| ID | Date | Status | Decision | Replaces | Amended / superseded by |
|---|---|---|---|---|---|
| D1 | 2026-10-21 | active | Two eSIM-selection strategies behind `SALE_ESIM_SELECTION=account\|pool` (per tenant since D22), default `account` until selling to a Free subscriberId is confirmed. `pool` uses our `esim_pool` table with `SKIP LOCKED` reservation. Account-mode reconcile auto-matches when exactly one candidate exists, otherwise an admin resolves by ICCID. | Q1 | n/a |
| D2 | 2026-10-21 | active, amended | For new-eSIM sales and add-plan orders (`affectPackageToSubscriber`), only Yesim codes 1, 2, 6, 8, 9, 10, 11, 12, 14, 17, 100 are definite failures. Everything else, including 3, 7, 18 and all unlisted network/timeout errors, is `needs_check`. Other commands: only code 18 and timeouts are unknown. | Q2 | D24: a definite failure **releases the hold** (there is nothing to refund). D26: "top-ups" -> "add plan" |
| D3 | 2026-10-21 | active, amended | Extend expiry, change package limits and block/unblock packages are admin/staff only, with a required `reason` in the audit log. Resellers/assistants may suspend/reactivate their own eSIMs. | Q5 | D24: a limit change adjusts the plan's hold. D26: resellers get more data by **adding a plan** (not "paid top-up"). D29: full status rules |
| D4 | 2026-10-21 | superseded | Direct sales debit the house wallet at Yesim cost; retail stored on the order; the house wallet may go negative with a warning threshold; connection page shows house wallet next to live Yesim balance. | Q3 | **D24** (house wallet follows the same hold rules and can never go negative). The "house wallet next to the live Yesim balance" display survives in D24 |
| D5 | 2026-10-21 | active | One currency per tenant. Tenant 1 uses EUR (configurable), so no FX in v1. The currency code is stored on wallets, plans, orders, holds and ledger rows. | Q4 | n/a |
| D6 | 2026-10-21 | active | Reconcile matches on `tsassigned`, not activation time, with a clock-skew margin `RECONCILE_CLOCK_SKEW_MIN` (default 5) before the order time. | A1 | n/a |
| D7 | 2026-10-21 | active, amended | "No matching package" is defined (same eSIM, ordered template, `tsassigned` in the window, not linked to another order). Yesim is re-queried immediately before any automatic failure decision. Account-mode orders are never failed automatically. An auto-match candidate must match exactly one waiting order. | A2, A4, A5 | D24: the automatic outcome is **release the hold**, not refund |
| D8 | 2026-10-21 | active, amended | Network errors on `affectPackageToSubscriber` are split: ECONNREFUSED, ENOTFOUND, EAI_AGAIN, pre-send TLS certificate errors (and `UND_ERR_CONNECT_TIMEOUT`, D16) are definite failures; everything else is `needs_check`. The list lives in the same file as the D2 codes. | A6 | D24: definite failure = release the hold |
| D9 | 2026-10-21 | active, amended | The Yesim write switch is checked before anything is reserved (503, nothing held). The `alerts` table ships in Phase 3. | A7, A10, Q13 | D24: "before any debit" reads "before any hold" |
| D10 | 2026-10-21 | active | Pool mode (selling to a Free subscriberId) is verified on the Yesim live test account first. `account` stays the default until it passes. | Y1 (part) | n/a |
| D11 | 2026-10-21 | active | `team` = a reseller's own assistants page, `assistants` = admin overview; one scoped `/assistants` resource. | Q6 | D23 for how permissions are computed |
| D12 | 2026-10-21 | active, amended | Documents: invoice, receipt (references a wallet top-up), statement, credit note. Gap-free numbers per tenant, type and year, made in the issuing transaction. Issued documents are immutable; corrections via credit notes. | Q7 | D24: no refunds; what an invoice bills (usage charges) is in [billing.md](billing.md) §9 |
| D13 | 2026-10-21 | active | Idempotency keys per user, 24-hour expiry. Same body returns the original result, different body 422, in progress 409. | Q8 | n/a |
| D14 | 2026-10-21 | active | Usernames and emails globally unique. Seed: tenant 1 (EUR), admin with forced password change, not platform_owner. | Q9, Q15 | D22 (enforced by the platform login directory), D32 (admin must also enrol 2FA) |
| D15 | 2026-10-21 | active, amended | Hosting `app.<domain>` / `api.<domain>`, `SameSite=Strict`, Origin check. Daily limit per tenant per UTC day counting attempts, default 200. No stock-moving endpoint in v1. | Q10, Q11, Q14 | D89: hosting is deferred; v1 development runs fully locally. The domain layout applies once hosting is chosen |
| D16 | 2026-10-21 | active | Usage by country is data-only (type 33) when Yesim can split it, otherwise mixed and flagged. `UND_ERR_CONNECT_TIMEOUT` is a definite-failure network error. | Q12, Q16 | n/a |
| D17 | 2026-10-21 | active | Yesim live test account: 25 real eSIMs, real networks, no rate limit, may cost money. Labelled `live-test`. | Y3 (part), Y4 | Confirmed valid by D35 |
| D18 | 2026-10-21 | active, amended | eSIM-scarcity guards: writes off by default; `YESIM_DAILY_SALE_LIMIT` env ceiling (3 on live-test); `YESIM_MAX_TOTAL_SALES` lifetime cap on new-eSIM sales per Yesim account (default 15), 503 `SALE_CAP_REACHED`. | (new) | D24/D26: counts new-eSIM orders in `pending`, `completed`, `needs_check` (no `refunded` status any more); `failed` and add-plan orders don't count. D42: kept as a counter with conditional updates. Confirmed valid by D35 |
| D19 | 2026-10-21 | active, amended | Manual live test plan with a 25-eSIM budget; read-only first; reuse sold eSIMs; cheapest plan. | (new) | D26 wording; D24 stages added in [live-test-plan.md](live-test-plan.md). Confirmed valid by D35 |
| D20 | 2026-10-21 | active | `scripts/yesim-smoke.js`: six read commands only, refuses writes, never prints secrets. Standalone until Phase 2, then ported to `scripts/yesim-smoke.ts` on top of `YesimClient`. | (new) | Confirmed valid by D35 |
| D21 | 2026-10-27 | active | Framework: NestJS (TypeScript strict) + Prisma 7 on MySQL 8.0.16+. Passport JWT; guards `JwtAuthGuard -> RolesGuard -> PermissionsGuard`; `ScopeService`; `@nestjs/schedule`; raw SQL only where needed. | Express plan (BUILD_SPEC v1) | n/a |
| D22 | 2026-10-28 | active, amended | Database per tenant. **Platform (control) DB:** tenant registry, per-tenant DB connection details (credentials encrypted at rest), platform users, login directory. **One MySQL DB per tenant** on the same server, each with its own MySQL user. Separate Prisma schemas and clients. `TenantConnectionManager`, tenant migration runner, provisioning script. **No foreign keys across databases.** `tenant_id` kept in tenant DBs as an extra check. Jobs run tenant by tenant. | "One database" (BUILD_SPEC §2) | D41 (explicit logged bypass), D44 (supplier token in the platform DB). Design choices A41–A53 approved (D63, below) |
| D23 | 2026-10-28 | active, amended | **Permissions.** The catalogue (`permission_modules`), the tenant envelope (`tenant_features`) and the role envelopes (`role_envelopes`) live in the **platform DB**. The catalogue is defined in code and synced to the platform DB on deploy. Staff-role grants and assistant toggles live in the **tenant DB**. **Effective permission = tenant envelope ∩ role envelope ∩ grants**, calculated on every request, never copied. Details: [permissions.md](permissions.md). | In-code `RESELLER_FIXED_SET` / "admin has everything" sets (BUILD_SPEC §4, architecture §5.3) | D55 (versioned cache allowed), D65 (envelope changes) |
| D24 | 2026-10-28 | active, amended | **Billing (BA review).** Resellers are charged **per MB used, after usage** (Yesim also charges us per MB after usage). Assigning a plan places a **hold** for the plan's maximum cost; usage is charged from the hold; the remainder is **released when the plan ends**. Plans can be assigned at zero balance but stay **blocked** until the wallet covers the hold, then **unblock automatically, oldest first**. **No refunds**: failed or unclear sales only release holds. The **house wallet** follows the same rules and **can never go negative**. The per-MB price definition is **OPEN** (waiting for Yesim's price Excel sample); the design isolates it. Details: [billing.md](billing.md). | Prepaid model (BUILD_SPEC §6), D4, "pay-as-you-go per MB is v2" (BUILD_SPEC §11) | D42 (conditional updates), D45–D54, D72–D80 (hold sizing, per-network per-reseller pricing) |
| D25 | 2026-10-28 | active | Usage is synced **frequently** (about every 15 minutes) for billing; ledger usage charges are **grouped** (per assigned plan per UTC day). | Nightly `usageSync` as the only usage source (BUILD_SPEC §7) | n/a |
| D26 | 2026-10-28 | active | **Terminology.** "Top-up" means topping up a reseller's **wallet** only. Adding a plan to an eSIM is **"add plan"**. An eSIM can have many plans. | "Top-up" for adding a package to an eSIM (all docs, `POST /orders/topup`, `OrderType.topup`) | n/a |
| D27 | 2026-10-28 | active, amended | Plan activation has three options: **activate now**, **first use**, **set date**. (Yesim supports all three natively on `affectPackageToSubscriber`: `validityPeriod`, no period, `activePeriod`.) | Implicit "first use" only | D46 (unfunded new eSIM: first use only) |
| D28 | 2026-10-28 | active, amended | **PIN/PUK and manual install details** (SM-DP+ address, activation code, LPA string) are shown to resellers and assistants who have **eSIM view** permission (within their scope). | "PIN/PUK never returned to resellers" (BUILD_SPEC §10), "PIN/PUK are never stored" (assumption) | D56 (read live, never stored, every view audited) |
| D29 | 2026-10-28 | active, amended | **eSIM status.** Resellers suspend/reactivate their own eSIMs. **END_OF_LIFE can only be re-enabled by Yesim** (never by us). Admins can set the other statuses. | BUILD_SPEC §6 eSIM actions (suspend/reactivate/end-of-life only) | D57 (suspension ownership), D58 (END_OF_LIFE confirmation) |
| D30 | 2026-10-28 | active | Coverage is a **filterable country list**, no continent grouping. | "Countries grouped by continent" (BUILD_SPEC §6) | n/a |
| D31 | 2026-10-28 | active | Usage export in **CSV and PDF**. | CSV only | n/a |
| D32 | 2026-10-28 | active, amended | **2FA and passkeys** available to all users in v1: **required for admins and staff**, optional for resellers and assistants. | "2FA hook for admins, Phase 5 if time allows" (BUILD_SPEC §10, §12) | D59–D61; D86 (2FA required for every account) |
| D33 | 2026-10-28 | active, amended | **Price list import.** An admin uploads Yesim's price Excel, applies our markup %, prices update, and an updated price list is produced for resellers. **Format OPEN** until the sample arrives. | (new) | D75, D78 (the import holds Yesim's per-network €/MB; no markup step; blanks = blocked networks). D85: prices are synced from Yesim's API, no Excel upload |
| D34 | 2026-10-28 | active | **Moved to v2:** IP whitelisting, reseller API, payment gateways (Stripe, PayPal, NOWPayments). | BUILD_SPEC §11 list (card payments, public API keys already there) | n/a |
| D35 | 2026-10-28 | active, amended | **Confirmations.** D17–D20 remain valid. Deviations A34–A40 are approved "with their conditions". | F1 (open), A34–A40 (proposed) | Conditions recorded by D38–D43 |
| D36 | 2026-10-28 | active, amended | **Docs structure.** BUILD_SPEC.md + `docs/` {CONVENTIONS, decisions, architecture, schema-platform, schema-tenant, permissions, endpoints, billing, live-test-plan, open-questions, TASKS} + `docs/reference/` (external material). Everyone reads CONVENTIONS.md and decisions.md before any work. | Decision log in BUILD_SPEC §13 + duplicate table in open-questions | D70 |
| D37 | 2026-10-28 | active, amended | **Repository hygiene.** Personal, machine-specific tool and editor files stay out of the repository (`.gitignore`). The committed read-first rule lives in CONVENTIONS.md. Committed files and commit messages talk only about the project, never about the tools used to write it. | (new) | D69 (local excludes, not `.gitignore`) |
| D38 | 2026-10-28 | active, amended | **A35 condition.** Hosted MySQL may need `log_bin_trust_function_creators=1` (or the host's equivalent) for the migration triggers. This must be confirmed for the dev and the production hosting before they're used. | Q-DOC1 | D89: development runs on local Docker MySQL 8.0 (flag set); only the production hosting remains to confirm |
| D39 | 2026-10-28 | active | **A36 condition.** Webhook routes skip the Origin check and get a **high** rate limit, so Yesim's retries are never throttled. They stay protected by the secret path (and the optional IP allow-list, D62). | Q-DOC1 | n/a |
| D40 | 2026-10-28 | active | **A37 condition.** `housekeeping` deletes **only temporary data**: expired idempotency keys; used or expired password-reset tokens and 2FA/passkey challenges; `yesim_api_logs` older than `YESIM_LOG_RETENTION_DAYS` (default **90**). It **never** deletes ledger rows, holds, usage charges, audit logs, orders, documents, or the `webhook_events` that reconcile needs (in v1: no `webhook_events` at all). | Q-DOC1; 180-day log retention | n/a |
| D41 | 2026-10-28 | active | **A40 condition.** Any cross-tenant or system access (jobs, the login-directory lookup, platform-owner work) goes through an **explicit, logged bypass** (`ScopeService.system(tenantId, reason)`, `PlatformAccess.crossTenant(reason)`). With a database per tenant, the tenant filter (extension) stays as a second layer. | Q-DOC1; A47's "no escape hatch at all" wording | n/a |
| D42 | 2026-10-28 | active | **Locking.** Balance and counter changes are **single conditional updates** inside the transaction (`UPDATE ... WHERE id = ? AND available_amount >= X`, then check exactly one row changed), **never read-then-write**. Applies to wallets (via a maintained `available_amount` column), the daily sale counter, the sale cap (now a counter) and the top-up/draft state claims. The raw wallet `SELECT ... FOR UPDATE` is no longer used. | Q-DOC1; wallet `FOR UPDATE` and cap "count under a lock row" designs | n/a |
| D43 | 2026-10-28 | active | **Phase 1 starts with verification** on MySQL 8.0 in Docker: run the migrations, triggers and raw queries, plus an **integration test running parallel holds and charges on one wallet**. | Q-DOC1 | n/a |
| D44 | 2026-10-28 | active | **Tenant Yesim token** (G1): stored in the platform DB in a per-tenant **supplier-connection table** (`tenant_supplier_connections`), **encrypted at rest (AES-256-GCM)**, the key only in the server environment. Never returned by any API, never logged. Only `YesimClient` decrypts it, per request or job. | G1; "Yesim token only in env" (BUILD_SPEC §10); env-var-name design (A50) | n/a |
| D45 | 2026-10-28 | active | **B1.** Billing MB is **binary**: 1 MB = 1,048,576 bytes, matching Yesim's docs. To be checked against the price Excel when it arrives. | B1 | n/a |
| D46 | 2026-10-28 | active, amended | **B4/B5: unfunded plans.** (1) **Add plan** without enough available balance: **not created at Yesim**. It's kept in our DB as **awaiting funds** and created at Yesim when funded (funding order per D50). No usable gap, and the validity clock starts only once it exists. (2) **New eSIM** without enough balance (Yesim must be called to get the eSIM and QR): only the **first use** activation option is allowed; assign, then **block the plan at once**. (3) **Funded** sales may use all three activation options. | B4, B5 | D63 (late "set date", daily-limit hold-back), D67 (Y12: no pre-blocked assignment, so the gap is accepted) |
| D47 | 2026-10-28 | active, amended | **B8: overshoot.** The hold covers the plan's full data, so overshoot only comes from rounding or a price change. Charge what the wallet can cover. Record any remainder as an **outstanding amount** on the account (wallets never go negative), **deduct it first from the next top-up**, **block new plans while anything is outstanding**, and alert admins. | B8 | D63 ("block" = refuse new plan orders) |
| D48 | 2026-10-28 | active | **B14: reseller plans kept** (confirmed by the BA as PC-04). Their selling price is what the reseller charges their own customers: informational, not used in our billing. | B14 | n/a |
| D49 | 2026-10-28 | active | **B3.** Discounts still apply, as a % off the reseller's per-MB rate, per reseller (optionally per plan). | B3 | D77 (both markup and discounts per reseller; confirmed, no longer a BA default) |
| D50 | 2026-10-28 | default, awaiting BA | **B6.** Funding queue: oldest first, but **skip ahead** to the next plan that fits if the oldest doesn't; the oldest **keeps its place** in line. | B6 | n/a |
| D51 | 2026-10-28 | default, awaiting BA | **B10.** The house wallet is funded by **admin credits** (manual, audit-logged), like reseller top-ups. | B10 | n/a |
| D52 | 2026-10-28 | default, awaiting BA | **B11.** Direct customers pay **outside the platform** in v1 (no card payments). The retail amount charged is recorded on the order. The invoice format awaits the accountant. | B11 | n/a |
| D53 | 2026-10-28 | default, awaiting BA | **B13.** Unfunded plans are **cancelled automatically** after a configurable period (default **30 days**), and admins are notified. A blocked plan that was created at Yesim and never used is deleted there. | B13 | n/a |
| D54 | 2026-10-28 | superseded | **B12.** Documents await the accountant. The **monthly statement** is designed around per-plan daily usage charges; tax wording is configurable. | B12 | D88 |
| D55 | 2026-10-28 | active | **P1: permission cache.** A short in-memory cache of effective permissions is allowed **only with immediate invalidation**: a permissions version per user and per tenant, bumped on any change to grants, roles or tenant features, and recomputed whenever a version changes. Maximum TTL **60 seconds** as a backstop. | P1 | n/a |
| D56 | 2026-10-28 | active | **Q-PIN.** PIN/PUK are **read live** from Yesim when requested, **never stored**, and **every view is audit-logged**. | Q-PIN | n/a |
| D57 | 2026-10-28 | active | **E1.** A suspension records who suspended the eSIM (admin or reseller). Resellers can reactivate **only their own** suspensions; admin suspensions (and alert-rule suspensions) are lifted only by admin/staff. | E1 | n/a |
| D58 | 2026-10-28 | active | **E2.** Admins can set END_OF_LIFE with a **typed confirmation** and a reason. Only Yesim can reverse it. | E2 | n/a |
| D59 | 2026-10-28 | active | **M1.** Passkeys can be used to log in **instead of password + 2FA**. Every account keeps a password for recovery. | M1 | n/a |
| D60 | 2026-10-28 | active, amended | **M2.** TOTP 2FA is built with authentication in **Phase 1**. Passkeys come in a later phase, **before go-live**. The "required" rule is **enforced from go-live**. Requirement level, *pending the supervisor's confirmation*: required for admin and staff, optional for resellers and assistants. | M2; D32's timing | D86: the requirement level is decided (required for every account) |
| D61 | 2026-10-28 | active | **M3.** Another admin can reset a user's 2FA (reason required, audit-logged). Users get one-time **recovery codes** at enrolment. If the only admin is locked out, the platform owner resets it through an **ops script**, also logged. | M3 | n/a |
| D62 | 2026-10-28 | active | **Q-V2-1.** The optional **allow-list of Yesim's webhook IP addresses** stays. Only **user** IP whitelisting moved to v2 (D34). | Q-V2-1 | n/a |
| D63 | 2026-10-28 | active | **Approvals and readings.** The supervisor approves D37–D62, the BA defaults D49–D54 (still awaiting the BA) and A41–A53 (recorded below). Agreed readings: (1) while an outstanding amount exists, **new plan orders are refused** (409 `OUTSTANDING_BALANCE`), not accepted as waiting; (2) a "set date" add plan funded **after** its start date is created with start = now (same period), recorded on the order; (3) a funded waiting add plan held back by the **daily sale limit** stays waiting (keeping its place) until the next UTC day, and **admins are alerted** (`plan_held_by_daily_limit`). | B-OUT, A-ACT2, A-DAY, A41–A53 | n/a |
| D64 | 2026-10-28 | active, amended | **Yesim cost tracking (v1, tenant 1).** Every usage charge records both **our per-MB price** to the wallet owner and **Yesim's per-MB cost** to us. Admin-only reports: **Yesim cost per period** (day/month/year), **per eSIM, reseller and country**; **profit = reseller charges − Yesim cost**; **reconciliation**: the live Yesim balance (`getResellerInfo`) next to the balance our records imply, with the difference highlighted. Shown on the finance/dashboard pages and the Yesim connection page. **Tenant-level funding** (charging future tenants a platform fee or per MB) is **v2, not designed now**. Design: [billing.md §18](billing.md#18-yesim-cost-tracking-and-reconciliation). | (new) | D78 (price and cost recorded per network line of each usage charge) |
| D65 | 2026-10-28 | active | **Role envelope changes (P2).** `plans` = real (Yesim) plans: admin M, staff M, reseller/assistant none. New `reseller_plans`: reseller M, assistant M (upper limit), admin/staff V. `alerts`: reseller V, assistant V (only admins/staff set rules). `assistants`: admin V, staff V (resellers manage theirs through `team`). New `profit_reports` (revenue, profit, Yesim cost, reconciliation): admin M, staff V (upper limit), reseller/assistant none; the revenue/profit dashboard chart uses this module, not `dashboard`. Table: [permissions.md §4](permissions.md#4-catalogue-v1-and-default-role-envelopes). | P2 defaults | n/a |
| D66 | 2026-10-28 | active | **Top-up requests policy.** One `topup_requests` module, but the policy separates **approve/reject** (admin/staff only) from **create/cancel** (reseller/assistant only). | (new) | n/a |
| D67 | 2026-10-28 | active | **Yesim answers.** **Y12:** a plan **can't** be assigned already blocked, so an unfunded new eSIM is assigned, then blocked at once (gap accepted, D46). **Y13:** blocked or unused plans **cost nothing**. | Y12, Y13 | n/a |
| D68 | 2026-10-28 | active | **v2 additions:** tenant-level funding (platform fee or per-MB charges to future tenants). | (new) | n/a |
| D69 | 2026-10-28 | superseded | The ignore entry for the local tool file lives in `.git/info/exclude` (local, never committed), so no committed file names the tool. | D37's `.gitignore` entry | D71 |
| D70 | 2026-10-28 | active | **Doc cleanup.** The archive folder and the one-off audit report are deleted; superseded docs are deleted, not archived, once their content is in the current docs and decisions.md (git history covers later changes). The schema drafts are renamed `docs/schema-platform.prisma` and `docs/schema-tenant.prisma`: the validated models Phase 1 copies into `prisma/`. | D36's `docs/archive/` | n/a |
| D71 | 2026-10-28 | active | The local tool instruction file is deleted, along with its ignore entry; nothing in the repository or its local git config refers to it. The read-first rule lives only in CONVENTIONS.md. | D69 | n/a |
| D72 | 2026-10-29 | active | **Hold sizing.** Default hold at plan assignment = **plan data × the highest reseller price among the networks in the plan's zone** (that reseller's own price, D78). Admins can set an optional **hold amount per plan** that overrides the default. | D24's "data × the plan's frozen rate" | n/a |
| D73 | 2026-10-29 | active | **Hold exhaustion.** When a plan's charged cost reaches its hold, the plan is **blocked automatically** (`modifySubscriberPrepaidPackageStatus`). It **unblocks automatically** when the wallet can fund a **new hold** (a refill of the same size, through the funding queue). Any excess becomes an **outstanding amount** (D47). | (new) | n/a |
| D74 | 2026-10-29 | active | **Admin plan form** shows the calculated hold amount and **warns when the zone mixes very different network prices**. | (new) | n/a |
| D75 | 2026-10-29 | active | **Networks without a data price** (blank in the price list) are **blocked**. Zones used for our plans must exclude them: when an admin creates or edits a zone or plan, such networks are listed and kept out (`createLocationZone` with the remaining TADIGs). If usage ever appears on a network with no price, it is **never charged 0**: admins are alerted and the usage is flagged for review. | (new) | n/a |
| D76 | 2026-10-29 | active | **Markup per reseller** (no tenant-wide markup). New resellers get a **default markup %** from tenant settings (admin-set); admins can change each reseller's markup. Changes are audit-logged and **apply from the moment they're saved**. Markup is editable by admins only; resellers never see Yesim's cost or other resellers' markups. | Single markup per price-list import (D33 design) | n/a |
| D77 | 2026-10-29 | active | **Discounts** stay a separate feature applied **on top of the markup**: % per reseller, optionally per plan; the most specific discount wins. Markup and discounts are **both per reseller**. D49 is no longer a "default awaiting BA". | D49's status | n/a |
| D78 | 2026-10-29 | active, amended | **Price formula.** Reseller price per MB for a network = **Yesim €/MB × (1 + reseller markup %) × (1 − applicable discount %)**. The price list is keyed by **network** (this answers B2). Usage is priced per network at rating time. | B2; frozen-rate design (billing §3) | D83 (late daily reports: kept estimated, finalised at the zone maximum only after 7 days, re-priceable later) |
| D79 | 2026-10-29 | active | **Direct sales** use a **tenant-level retail markup %** (admin setting). | (new) | n/a |
| D80 | 2026-10-29 | active | **Plan price display:** a **range** across the zone's networks plus a **typical (median)** price, **per viewer** (each reseller sees their own prices). | (new) | n/a |
| D81 | 2026-10-29 | active | **Agreed readings.** A-TIME (markup, discount and price-list changes apply to usage **rated** after the save, including plans already assigned; holds already placed aren't resized), A-MKUP (resellers and assistants never see any markup %, their own included), A-REFILL (a refill hold uses the same size rule as the first hold and joins the **back** of the funding queue) and A-ZONE (when a price list blanks a network in an active plan's zone: new sales of that plan are blocked until it's re-zoned, admins are alerted, assigned plans keep working, usage on that network goes to review) are agreed as written in billing.md. | A-TIME, A-MKUP, A-REFILL, A-ZONE | n/a |
| D82 | 2026-10-29 | active | **Estimated charges.** Usage metered every ~15 minutes is charged provisionally at the **zone's highest price** (for that buyer). Resellers, assistants and admins see these charges labelled **"estimated"** until the nightly per-network re-pricing finalises them. | (reading of D25/D78) | n/a |
| D83 | 2026-10-29 | active | **Late per-network reports (A-RATE changed).** If Yesim's daily per-network usage report for a day is late, that day's charges **stay estimated** (not final, not posted) and admins are **alerted after 2 days**. They're re-priced per network **as soon as the report arrives**. Only after a configurable period (tenant setting `usage_rating_finalise_days`, default **7**) are they **finalised at the zone's highest price**. An admin can **re-price** such a finalised day later when the data arrives (audit-logged). | A-RATE (rate at the zone maximum after 2 days) | n/a |
| D84 | 2026-10-29 | active | **A-SPREAD.** The zone price-spread warning threshold is a **tenant setting** `zone_price_spread_warning_ratio`, default **3.0** (max/min Yesim €/MB over the zone's priced networks). It is a **warning only**: even single-country zones can exceed it (Italy is about 6×). | A-SPREAD | n/a |
| D85 | 2026-10-29 | active | **Price list source (Y15, A-PRICE).** Prices are **maintained by Yesim and synced via the API** (our reseller tariff and its per-network rules). The layout is the one in `docs/reference/PriceList.csv`: Country, Country code, ISO2, Operator, TADIGs, MCC-MNC, "Data, €/MB", voice/SMS columns (ignored), 4G/5G/VoLTE flags. The CSV is a **reference and test fixture**, not an upload format. | Y15, A-PRICE; D33's Excel upload | n/a |
| D86 | 2026-10-29 | active | **2FA required for every account:** admin, staff, reseller and assistant. Platform owners stay required, as before. A **passkey** may replace password + 2FA at login. Enforced **from go-live**; TOTP built in Phase 1. | M2-level; D32/D60's "optional for resellers and assistants" | n/a |
| D87 | 2026-10-29 | active | **Y16.** Yesim always returns PIN/PUK for our eSIMs. **D56 stays**: read live, never stored, every view audit-logged. (Y12 and Y13 re-confirmed as recorded in D67.) | Y16 | n/a |
| D88 | 2026-10-29 | active | **B12.** Statements **and invoices** are based on the **per-MB usage charges** (per plan per day, as in billing.md). Tax wording stays a **configurable tenant setting**. | B12; D54 | n/a |
| D89 | 2026-10-29 | active | **Hosting deferred.** v1 development runs **fully locally**: MySQL 8.0 in Docker (`docker-compose`), backend and frontend run locally. Phase 1 has no hosting-specific assumptions. "Triggers on hosted MySQL" (D38) stays open as a hosting question. | D15's hosting layout (until hosting is chosen); D38 for development | n/a |
| D90 | 2026-10-29 | active | **Yesim access through our VPN.** Yesim whitelists our VPN's IP, so **every call to Yesim** (smoke script, sync jobs, live tests) needs the VPN connected. **Automated tests never call Yesim** and must not need the VPN. The smoke script prints "check the VPN connection / whitelisted IP" for connection errors and for error 9 (`SRC_IP_NOT_AUTHORISED`). Production will need this VPN or its own whitelisted IP (open hosting question). | (new) | n/a |
| D91 | 2026-10-29 | active | **Test account credentials** go **only in the local `.env`**: never committed, never written into docs, logs or test fixtures. `.env.example` lists every Yesim setting name with placeholder values; `.env` stays git-ignored. | (new) | n/a |
| D92 | 2026-10-29 | active | **Live test start.** `YESIM_ALLOW_WRITES` stays `false`. The read-only smoke script is the **first** thing run against the test account. Webhook testing later needs a **tunnel** to the local backend (live-test-plan, Phase 5). | (new) | n/a |
| D93 | 2026-10-29 | active | **Phase 1 review.** Agreed: **A-DBTLS** (MySQL connections always use TLS; the server certificate is verified once hosted, `DB_TLS_CA_FILE` required in production), **A-LOCK** (10 wrong passwords in a row lock an account for 15 minutes), **A-PROV** (provisioning inserts the tenant row before reserving the admin's names). | A-DBTLS, A-LOCK, A-PROV | n/a |
| D94 | 2026-10-29 | active | **A-ASST.** Admins can **disable (or re-enable) any assistant immediately**, audit-logged; the assistant's sessions end at once. Resellers keep managing their own team. Admin and staff otherwise stay view-only on assistants (D65). | A-ASST | n/a |
| D95 | 2026-10-29 | active | **TOTP before go-live.** The in-house TOTP code (RFC 6238, Phase 1) must be **reviewed, or replaced by a maintained library**, before go-live. | (new) | n/a |

## Approved deviations from the spec (D35)

Approved by the supervisor on 2026-10-28 "with their conditions" (D35). The conditions are D38–D43. Two of
them apply across the board:
- **General:** the locking rule (D42).
- **General:** Phase 1 starts with verification on MySQL 8.0 in Docker (D43).

| ID | Deviation | Conditions |
|---|---|---|
| A34 | One runtime raw query beyond the spec's two examples: `FOR UPDATE SKIP LOCKED` to reserve a pool eSIM (pool mode only) | No extra condition beyond D42/D43. (Since D42 the wallet `FOR UPDATE` example is gone, so the runtime raw queries are only this and the reports.) |
| A35 | Hand-written SQL in migrations: CHECK constraints, append-only and immutability triggers, back-fills | D38: hosted MySQL may need `log_bin_trust_function_creators=1` or equivalent; confirm for dev and production |
| A36 | Two global guards before the spec's three: `ThrottlerGuard`, `OriginGuard` | D39: webhook routes skip the Origin check and get a high rate limit; still protected by the secret path |
| A37 | Jobs beyond the spec's five: `poolSync`, `housekeeping` (and, since D22/D24, the platform and billing jobs in [architecture.md §8.1](architecture.md#81-job-list)) | D40: housekeeping deletes only temporary data (list in D40); log retention default 90 days |
| A38 | Extra decorators: `@AllowPasswordChangeOnly()`, `@SkipOriginCheck()`, `@Idempotent()` (since D22: `@PlatformApi()`; since D32: `@AllowMfaEnrolmentOnly()`) | No extra condition |
| A39 | Resource policies (`*.policy.ts`) in the service layer | No extra condition |
| A40 | Prisma query extension rejecting tenant-model queries without the right `tenantId` (adjusted for D22: bound to the client's tenant) | D41: every cross-tenant/system access uses an explicit, logged bypass; the tenant filter stays as a second layer |


## Approved design choices for D22 (A41–A53, approved by D63)

- **A41. Runtime tenant users get DML rights only** (`SELECT, INSERT, UPDATE, DELETE` on their own DB). DDL
  (create database/user, migrations, triggers) uses a separate **provisioner account** that only the scripts
  get (`MYSQL_PROVISIONER_URL`); the API refuses to start if it's set. So the app can't drop the append-only
  triggers or touch another database.
- **A42. No `POST /platform/tenants` in v1.** Creating a tenant needs the provisioner account, so it's
  script-only (`npm run tenant:provision`). The platform API keeps list/detail, suspend/reactivate, supplier
  config and migration reports.
- **A43. `platform_owner` moves out of tenant 1** into `platform_users`. It has no tenant permissions, and its
  tokens work only on `@PlatformApi()` routes (new `PrincipalKindGuard`); tenant tokens are refused there.
- **A44. Login directory writes use reserve -> commit -> confirm**, because one transaction can't span two
  databases. A `directoryReconcile` platform job repairs anything a crash leaves behind, with the tenant DB as
  the source of truth. Usernames and emails are never released (also not when a user is disabled).
- **A45. Tenant migrations are expand-only within a release**, so a tenant keeps being served while it is
  `migrating`. A tenant whose migration **failed**, or whose schema is older than the running code, gets
  503 `TENANT_MAINTENANCE` (that tenant only); `/health` shows the count. Deploy order: platform ->
  tenants -> code. The runner pre-flights every tenant before changing anything, then stops at the first
  failure and records every tenant as applied / up to date / failed / not attempted.
- **A46. Tenant DB rows carry `tenant_id` as an FK to a one-row `tenant` table** holding the tenant's own ID.
  A row with another tenant's ID can't be written. When a client is created, that row is also checked
  against the registry (binding check).
- **A47. A40 adjusted:** the tenant-guard extension is bound to each tenant client and also requires
  `tenantId` to **equal** the client's tenant. *(Amended by D41: cross-tenant/system access goes through an
  explicit, logged bypass.)*
- **A48. Webhook URLs include the tenant:** `/webhooks/yesim/:tenantId/:secret/...`, with a per-tenant
  secret.
- **A49. Password-reset tokens include the tenant ID** (`<tenantId>.<random>`), so the reset is looked up in
  one database only.
- **A50. Supplier guards combine with env** *(the token part is now D44: encrypted in the platform DB)*: writes need the env master switch **and** the tenant flag; limits
  are the minimum of env and tenant row. A Yesim account can belong to only one tenant (unique key), so the
  per-account sale cap (D18, A22) still holds.
- **A51. Connection defaults:** 5 connections per tenant client, at most 50 open tenant clients, idle clients
  closed after 10 minutes, registry cached 30 s (so a suspension takes up to 30 s in other processes). The
  boot check warns when the total could exceed MySQL's `max_connections`.
- **A52. Jobs run tenants one at a time** by default (`JOB_TENANT_CONCURRENCY=1`). `job_locks` and `job_runs`
  live in each tenant DB; platform-wide jobs have their own tables in the platform DB.
- **A53. Names:** platform DB `esim_platform`; tenant DBs and users `esim_t_<id>` (tenant 1 = `esim_t_1`);
  tests use `esimtest_`.

## Accepted assumptions

These were proposed as "accepted unless you say otherwise" and never rejected. They are in force.

| ID | Status | Assumption | Amended / superseded by |
|---|---|---|---|
| A3 | active | Auto-match cost cap: one `listSubscriber` per run plus one V2 call per candidate; above `RECONCILE_MAX_CANDIDATES` (200) go manual. | n/a |
| A8 | active | Pool quarantine: definite failure codes 6, 11, 12, 14, 17 quarantine the reserved eSIM; other definite failures return it to `available`. | n/a |
| A9 | superseded | House-wallet warning threshold default `0.00` (warn when negative). | D24: the house wallet can't go negative; the setting becomes a **low-balance** warning (default `0.00` = off) |
| A11 | active | TLS definite-failure list = certificate-verification errors only. | n/a |
| A12 | active | `RECONCILE_CLOCK_SKEW_MIN` is env config. | n/a |
| A13 | active | Document numbers restart each year (per tenant + type + year, tenant timezone). | n/a |
| A14 | active | One `invoices` table for all four document types + `document_sequences`. | n/a |
| A15 | active | PDF rendered once at issue and stored with its SHA-256. | n/a |
| A16 | active | Document immutability enforced in code and by MySQL triggers. | n/a |
| A17 | active | A receipt is issued inside the wallet top-up approval transaction (from Phase 5). | n/a |
| A18 | active | Credit notes: admin only, reason required, total credits ≤ original. | n/a |
| A19 | active, amended | Idempotency key released if the request fails before any side effect. | D24: "insufficient balance" is no longer a failure (the plan is assigned blocked) |
| A20 | superseded | `refunded` orders count toward the total cap. | D24 (no `refunded` status) |
| A21 | active | Effective daily limit = min(tenant setting, env ceiling) (since D22 also the tenant supplier row). | n/a |
| A22 | active, amended | The total cap is per Yesim account; sales outside our platform aren't counted. | D22: a Yesim account belongs to one tenant (A50, approved). D42: it's a counter changed by conditional updates and recounted nightly, no longer a count under a lock row |
| A23 | active | `scripts/yesim-smoke.js` has its own minimal `fetch` until Phase 2. | n/a |
| A25 | active | Prisma 7 stable (7.10.x), not the 8.0 RC. | n/a |
| A26 | active | `Int` IDs; BigInt only on append-heavy tables and for bytes. | n/a |
| A27 | active | Job locks as a `job_locks` lease table, not `GET_LOCK`. | n/a |
| A28 | active | Explicit `Restrict/Restrict` referential actions. | n/a |
| A29 | active | Append-only triggers on `audit_logs` and `wallet_ledger`. | n/a |
| A33 | active | ES2+ raw status string is the source of truth for install status. | n/a |
