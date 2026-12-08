# Tasks

The work list per phase ([BUILD_SPEC.md §12](../BUILD_SPEC.md#12-phases-each-ends-with-a-review-checkpoint)).
Each phase ends with a review checkpoint: summarise what was built and which assumptions were used, then pause
until approved.

- Tick a box only when the task is done **and tested**.
- At the end of every phase, run `npm run docs:openapi` and commit the regenerated
  `postman/esim-platform.openapi.json` (API docs for Postman).
- **Blocked by** names the open question (in [open-questions.md](open-questions.md)) whose assumption the
  task uses. Build on the assumption, keep it in one place, and list it in the phase summary.

## Phase 0: Plan (docs only)

- [x] BUILD_SPEC.md merged with all decisions (D1–D69)
- [x] CONVENTIONS.md with the read-first rule; decisions.md as the single decision log
- [x] architecture.md, schema-platform.md + schema-platform.prisma, schema-tenant.md + schema-tenant.prisma (both `prisma validate`d)
- [x] permissions.md (D23), billing.md (D24–D27), endpoints.md
- [x] live-test-plan.md, the Yesim smoke script (now `scripts/yesim-smoke.ts`, D98)
- [x] Audit and reorganisation of the docs (findings resolved; superseded files removed, D70)
- [x] Answers of 2026-10-28 recorded (D37–D62); `.gitignore` for local files and secrets
- [x] Approvals of 2026-10-28 recorded (D63–D69): D37–D62, BA defaults, A41–A53, envelope changes, Yesim
      cost tracking, Y12/Y13
- [x] Review of 2026-10-29 recorded (D81–D92): agreed readings, estimated charges, late reports, spread
      setting, price sync from the API, 2FA for every account, Y15/Y16, B12, local-only development, VPN
      access, credentials only in the local `.env`; `.env.example`; smoke script VPN hints
- [ ] Still open, not blocking Phase 1: hosting items (open-questions §6), Y14, Y17, Y18, A-PSYNC,
      A-REPRICE, BA confirmation of D50–D53

## Phase 1: Foundation

**First: verification (D43)**
- [x] Local MySQL 8.0 in Docker via `docker-compose` (`time_zone=+00:00`,
      `log_bin_trust_function_creators=1`; D43, D89): run every migration, CHECK, trigger and the raw queries;
      check the open-questions §7 list
- [x] Integration test: many **parallel holds, charges, releases and credits on one wallet** with the
      conditional updates (D42); every invariant holds afterwards

**Setup**
- [x] NestJS skeleton (TypeScript strict), ESLint (bans `$queryRawUnsafe` except `mysql-admin.ts`; requires a
      reason string for `ScopeService.system` / `PlatformAccess.crossTenant`, D41), Jest
- [x] Validated config (`src/config/env.ts`); the API never uses `MYSQL_PROVISIONER_URL` (it drops it
      at start; refused in production); one `.env` for the API and the scripts (D101)

**Databases (D22)**
- [x] Prisma: platform + tenant schemas and clients; `platform_init` + tenant `phase1_core` migrations
      (incl. CHECKs and triggers)
- [x] `PlatformPrismaService`, `TenantConnectionManager` (leases, single-flight, binding check, idle close,
      limits), `TenantDb`
- [x] Tenant-guard extension bound to the client's tenant (A40/A47)
- [x] `scripts/provision-tenant.ts` (resume/abort), `scripts/migrate-tenants.ts` (pre-flight, stop on
      failure, report), `npm run db:setup` (tenant 1)

**Permissions (D23)**
- [x] `permission-catalogue.ts` + `npm run permissions:sync` + boot hash check
- [x] `EffectivePermissionsService` (tenant ∩ role ∩ grants; in-memory cache keyed by the four permission
      versions, TTL ≤ 60 s, D55), `PermissionsGuard`,
      `RolesGuard`, `PrincipalKindGuard`, `ScopeService`
- [x] Default role envelopes per D65 (`plans` vs `reseller_plans`, `alerts` view for resellers, `assistants`
      view for admin/staff, `profit_reports`). The top-up create vs approve policy (D66) ships with the
      `topup_requests` module in Phase 3; its envelope is in place
- [x] Platform endpoints for features and role envelopes

**Auth**
- [x] Login via the platform directory, JWT cookie, logout/logout-all, me, change password, forgot/reset
      (tenant ID in the token)
- [x] **TOTP 2FA + one-time recovery codes** (D60); enrolment rule for **every account** (D86) behind
      `MFA_REQUIRED_ENFORCED` (on from go-live); admin reset with reason (D61) + `npm run ops:reset-mfa` for the only-admin case; auth
      challenges table + platform housekeeping (D40)
- [x] Login directory reserve/confirm + `directoryReconcile` job

**Resources**
- [x] Users (username change admin-only, MFA reset), staff roles (grant validation against envelopes),
      resellers, assistants (toggles ≤ reseller), settings
- [x] Audit log (interceptor + `AuditService`), platform audit, exception filter, `/health`

**Tests** (`npm test`: unit, db and e2e, run one at a time)
- [x] Tenant isolation (every resource), connection isolation (architecture §11), permission envelope tests,
      audit assertion
- [x] Platform operations: `directoryReconcile` (stale + daily full pass), `platformHousekeeping`, migration
      runner pre-flight/abort, provisioning failure + abort
- [x] Phase 1 review: summary of what was built and the assumptions used (A-DBTLS, A-LOCK, A-PROV)

## Phase 2: Yesim + catalogue

- [ ] `YesimClient` (write switch env AND tenant, logging, error lists, limiter per tenant; **decrypts the
      tenant's token per request/job**, D44), supplier registry per tenant, `tenant_supplier_connections`
      (token AES-256-GCM, webhook secret hash). `npm run tenant:supplier -- --from-env` with discovery is done
      (D98); Phase 2 adds the write switch, logs and limiter to `YesimClient`
- [x] Smoke script on `YesimClient`'s read-only core, with discovery (`npm run yesim:smoke`, D98; done early)
- [ ] `GET /yesim/connection`, Yesim logs, job runs, run-job endpoint and script
- [ ] `catalogSync`; plans (no prices; activation requires a fully priced zone; optional hold override, D72)
- [ ] **Price list sync** (D33, D78, D85): `priceListSync` job + `POST /price-lists/sync`
      (`listResellerTariff` -> `listTariffRule`), match networks (TADIG / network ID), blank = blocked
      networks, new version only when changed, differences + affected plans alerted (A-PSYNC), no markup,
      per-reseller download (csv/xlsx/pdf) in the PriceList.csv column order. Tests use PriceList.csv as the
      fixture. Uses Y18
- [ ] `PricingService` (D78): Yesim €/MB per network × (1 + reseller markup) × (1 − discount); retail markup
      for direct sales (D79); binary MB (D45); plan price range + median per viewer (D80)
- [ ] Per-reseller markup (default from settings, admin-only edit, audited, D76); discounts on top (D77)
- [ ] Zones: unpriced networks blocked, `POST /zones` via `createLocationZone` with priced TADIGs only (D75);
      admin plan form pricing preview, hold calculation, spread warning (tenant setting, warning only; D72, D74,
      D84)
- [ ] Discounts (D77), reseller plans (informational, D48), pricing preview
- [ ] Coverage: flat filterable country list (D30)

## Phase 3: Money + selling + eSIMs

- [ ] Wallets (incl. house wallet; admin credits, D51), ledger, **holds**, `available_amount` +
      `outstanding_amount` with CHECKs, **all changes as single conditional updates** (D42), adjustments
- [ ] Wallet top-up requests (approve -> credit -> outstanding recovered first (D47) -> funding queue)
- [ ] **New eSIM + add plan** flow (D24, D26, D27, D46): idempotency, cap counter, daily counter, hold
      active/waiting; **unfunded add plan = `awaiting_funds`, nothing at Yesim; unfunded new eSIM = first use
      only, assign then block**; outstanding blocks new plans (D47); direct `retailAmount` (D52); both selection
      modes, `esim_pool` + `poolSync`. Uses A-ACT, A-ACT2, A-DAY, B-OUT
- [ ] **Funding queue** (oldest first, skip ahead; D50) sending funded add plans to Yesim +
      **PackageStateEnforcer** (block/unblock) + `fundingQueue` job; waiting-plan cancel + `waitingPlanExpiry`
      (30 days, D53); `plan_held_by_daily_limit` admin alert (D63)
- [ ] `reconcileOrders` (release instead of refund), resolve, check
- [ ] eSIM list/detail/actions: suspend/reactivate with suspension ownership (D57), admin status with typed
      END_OF_LIFE confirmation (D58), package actions with hold changes, **credentials (PIN/PUK live read,
      never stored, every view audited) and install details** (D28, D56)
- [ ] Inventory + `inventorySync`, customers, built-in alerts
- [ ] Tests: billing invariants (property-style), funding vs posting concurrency, no-refund guarantee

## Phase 4: Usage + billing + dashboard

- [ ] Webhooks (per tenant URL, secret hash, high rate limit D39, optional Yesim IP allow-list D62; usage
      webhook meters at once)
- [ ] **`usageRating`** (D78): re-rate each day per network from `usageSync`'s per-operator usage; usage
      lines with cost/markup/discount/price; unpriced usage review (D75); late reports stay estimated, alert
      after 2 days, finalise at the zone maximum after 7 (tenant settings), admin re-pricing of finalised days
      with `usage_reprice` (D83, A-REPRICE). Uses Y17
- [ ] **Estimated** labelling of accruing charges in every usage, wallet and dashboard response and export
      (D82)
- [ ] **Hold exhaustion** (D73): block at the hold, refill hold through the funding queue, unblock
- [ ] **`usageMeter`** every 15 min (D25), **usage charges**, plan-end settlement, overshoot -> outstanding
      (D47). Uses Y14
- [ ] **`usagePosting`** (one ledger row per plan per day; B7, B9), **`billingVerify`**
- [ ] `usageSync` (reports, Yesim cost check), `packageSync`
- [ ] Usage endpoints, usage charges endpoint, **usage export CSV + PDF** (D31), transactions CSV
- [ ] Dashboard: usage, statuses, plans sold, transactions, top 10, by country, wallets (reserved, waiting),
      house wallet; revenue/profit chart under `profit_reports` (D65)
- [ ] **Yesim cost tracking (D64):** usage charges carry `price_per_mb` + `cost_per_mb`; `/reports/yesim-cost`
      (period, eSIM, reseller, country; A-CTRY), `/reports/profit`, exports; **reconciliation** (opening /
      payment / correction entries, live `getResellerInfo` balance vs implied, highlighted difference,
      `supplierBalanceSnapshot` job, `yesim_balance_mismatch` alert; A-RECON); reconciliation block on the
      Yesim connection page

## Phase 5: Alerts, invoices, notifications

- [ ] Alert rules (incl. auto-suspend via `rule_suspended`), email notifications, in-app notifications
- [ ] `housekeeping` limited to temporary data, log retention 90 days (D40) (job itself ships in Phase 2)
- [ ] Documents: receipt per wallet top-up, **statements and usage invoices based on per-MB usage charges**
      (per plan per day) with tax wording as a tenant setting (D88), credit notes, gap-free numbering,
      immutability, stored PDFs. Direct-customer invoices per D52
- [ ] **Passkeys** (WebAuthn: registration, passwordless login replacing password + 2FA, D59), **before
      go-live** (D60)
- [ ] Go-live switch: `MFA_REQUIRED_ENFORCED=true` (2FA for every account, D86)
- [ ] README: setup, run, test, deploy order (`migrate:platform` -> `permissions:sync` -> `migrate:tenants`
      -> code)

## Live testing (manual, alongside the phases)

Follow [live-test-plan.md](live-test-plan.md). Every session runs from the office network (D100); credentials live
only in the local `.env` (D91). Stage 1 (read-only smoke script, `YESIM_ALLOW_WRITES=false`) comes first
(D92); later stages when their phase is done.
