# Change plan: v1 billing, usage and Yesim model (tenant 1)

Status: **approved 2026-12-09** with the gap decisions in §8; recorded as D102–D110 in
[decisions.md](decisions.md). Spec: [BUILD_SPEC.md](../BUILD_SPEC.md) ("Changed in this update", §5–§9,
§12). Design: [billing.md](billing.md).

Scope: the **tenant database** and tenant-level code only. The platform database, tenant resolution, roles,
permissions and 2FA are unchanged.

## 1. Where the code stands

- **Phase 1 is built** (auth, users, roles, resellers, assistants, settings, audit). The live tenant schema
  (`prisma/tenant/schema.prisma`) holds only Phase 1 tables. `reseller_profiles.markup_percent` already
  exists.
- **Holds exist only in design files and tests:** `docs/schema-tenant.prisma` (design of every phase),
  `prisma/tenant/raw-sql/phase3_money_selling.sql` (CHECKs applied by the Phase 1 verification),
  `test/db/wallet-concurrency.db-spec.ts`, `test/db/mysql-verification.db-spec.ts`, four settings in
  `src/modules/settings/settings.catalogue.ts`, and the docs.
- No wallet, order or usage table has been migrated into any tenant database yet, so **no data migration is
  needed**: the Phase 3/4 design is changed before it is built.

## 2. Schema changes (tenant database only)

All changes go into `docs/schema-tenant.prisma` (the design), its raw-SQL companions, and
`scripts/build-tenant-schema.js` (`PHASE_MODELS`). They become real migrations when Phase 2–4 ship.

### 2.1 Removed

| Item | Kind | Why |
|---|---|---|
| `wallet_holds` | table | holds removed |
| `usage_charges` | table | per-hold per-day charges replaced by per-record charge lines |
| `usage_daily_country` | table | rebuilt from `usage_records` (see `usage_daily` below) |
| `HoldStatus`, `UsageChargeStatus`, `RateBasis` | enums | hold / estimate / re-pricing states |
| `UsageLineStatus` values `superseded`, `resolved`, `waived` | enum values | no re-pricing; review handled by `charge_status` |
| `wallets.reserved_amount`, `available_amount`, `outstanding_amount` | columns | one money figure: `balance` |
| `LedgerType` `usage_reprice`, `outstanding_recovery`, `deposit` | enum values | house-wallet credits become top-ups |
| `LedgerRefType` `usage_charge`, `usage_charge_line` | enum values | replaced by `usage_collection_run` |
| `OrderStatus` `awaiting_funds`, `cancelled` | enum values | no unfunded plans |
| `orders.package_should_be_active`, `orders.admin_blocked`, `orders.rule_suspended` | columns | block state moves to `esim_packages` |
| `plans.hold_amount_override` | column | D72 removed |
| CHECKs `chk_wallets_amounts`, `chk_holds_amounts`, `chk_holds_waiting_clean`, `chk_uc_amounts`, `chk_uc_posted` | raw SQL | their columns/tables are gone |

### 2.2 Changed

| Table | Change |
|---|---|
| `wallets` | Only `balance` left (`DECIMAL(18,6)`, G10). New `stop_threshold DECIMAL(14,4) NULL` (null = tenant default for its kind), `service_state` (`active` \| `stopping` \| `stopped` \| `restoring`), `service_state_at`. CHECK `stop_threshold >= 0`. No CHECK on the balance sign: any wallet may go below zero between runs. The house wallet uses the same stop fields (G3). |
| `wallet_ledger` | `type` ∈ `topup`, `adjustment`, `usage_charge`. `reference_type` ∈ `topup_request`, `usage_collection_run`, `manual`. New `reason` (`VARCHAR(500)`, required for adjustments: CHECK). `amount`, `balance_after` `DECIMAL(18,6)`. Unique `(wallet_id, type, reference_type, reference_id)` kept: one usage row per wallet per run. Append-only triggers kept. |
| `topup_requests` | New `source` (`reseller_request` \| `admin_recorded`). `reseller_id` nullable (house-wallet top-ups). An admin-recorded top-up is stored as an already-approved row, so the receipt CHECK (`chk_inv_receipt_topup`) still holds. |
| `reseller_profiles` | New `sale_yesim_account_id INT UNSIGNED NULL` (OPEN item 4). Stop fields live on `wallets`. |
| `esim_packages` | New `admin_blocked BOOL`, `admin_blocked_by_user_id`, `admin_blocked_at`, `system_blocked BOOL`, `started_at` (first activation seen). Index `(tenant_id, state, started_at)` for poll targeting. |
| `esims` | New `usage_polled_at`, `usage_next_poll_at`, `usage_poll_error VARCHAR(255)`, `usage_poll_failures SMALLINT`. Index `(tenant_id, usage_next_poll_at)`. |
| `orders` | Keeps `retail_amount`, `yesim_account_id` (the group the sale drew from). `OrderStatus`: `pending`, `completed`, `failed`, `needs_check`. |
| `usage_daily` | Becomes a rollup maintained in the same transaction as record inserts, keyed `(esim_id, usage_date, usage_type, mcc, mnc)`: `quantity`, `record_count`, `cost_amount`, `charge_amount`. Feeds the dashboard so reports don't scan `usage_records`. |
| `alerts` | New types (strings): `wallet_service_stopped`, `wallet_service_restored`, `credit_threshold`, `usage_cost_fallback`, `usage_needs_review`, `yesim_account_not_package_only`, `usage_collection_failing`, `service_enforcer_failing`. |

### 2.3 New tables

**`yesim_accounts`**: eSIM groups from `listResellerAccount`.
`id`, `tenant_id`, `yesim_account_id` (unique per tenant), `name`, `package_only BOOL`, `raw JSON`,
`first_seen_at`, `last_synced_at`, `gone_at NULL`.

**`usage_collection_runs`**: one per `usageCollect` run.
`id BIGINT`, `tenant_id`, `kind` (`scheduled` \| `near_threshold` \| `webhook` \| `manual`), `source`
(`per_esim`; later `bulk`), `days_requested JSON`, `started_at`, `finished_at`, `status`, `esims_targeted`,
`esims_polled`, `esims_failed`, `records_new`, `records_duplicate`, `records_charged`, `charge_total`,
`error_summary JSON`.

**`usage_records`**: every record Yesim returns, saved once.
`id BIGINT`, `tenant_id`, `esim_id`, `reseller_id NULL` (owner at collection), `yesim_subscriber_id`,
`session_id VARCHAR(255) NULL`, `session_key CHAR(64)` (SHA-256 of `sessionId`, empty string when missing,
G12), `usage_date_utc DATETIME(0)`, `usage_type TINYINT`, `quantity BIGINT UNSIGNED` (latest larger value,
G8), `reseller_cost DECIMAL(24,10)` (latest larger value), `charged_cost DECIMAL(24,10)` (sum of its lines'
cost), `revision_count SMALLINT`,
`reseller_prepaid_package_qty BIGINT`, `mcc`, `mnc`, `country_iso2`, `country`, `operator`,
`operator_id NULL` (matched to `operators`), `yesim_account_id`, `imei`, `rat`, `apn`, `raw JSON`,
`collection_run_id`, `charge_status` (`charged` \| `not_charged_type` \| `needs_review` \| `house`),
`created_at`.
**Unique** `(tenant_id, yesim_subscriber_id, session_key, usage_date_utc, usage_type)`: the exactly-once key.
Indexes: `(tenant_id, reseller_id, usage_date_utc)`, `(tenant_id, esim_id, usage_date_utc)`,
`(tenant_id, charge_status)`.

**`usage_record_revisions`**: every time a known record comes back with different values (G8).
`id BIGINT`, `tenant_id`, `usage_record_id`, `collection_run_id`, `old_quantity`, `new_quantity`,
`old_reseller_cost`, `new_reseller_cost` (`DECIMAL(24,10)`), `kind` (`increase` \| `decrease_ignored`),
`charge_line_id NULL`, `created_at`. Index `(tenant_id, created_at)`.

**`usage_charge_lines`**: one per charged record, plus one per charged increase.
`id BIGINT`, `tenant_id`, `usage_record_id`, `revision` (0 = first charge; n = the n-th increase),
**unique** `(usage_record_id, revision)`, `wallet_id`, `reseller_id NULL`, `esim_id`,
`usage_date_utc`, `usage_type`, `quantity`, `country_iso2`, `operator_id`,
`cost_amount DECIMAL(24,10)` (our cost, or the increase), `cost_source` (`yesim` \| `price_list_fallback`),
`cost_per_mb_fallback NULL`, `price_list_version_id NULL`, `markup_percent`, `discount_id NULL`,
`discount_percent`, `plan_id NULL` (G7), `charge_amount DECIMAL(24,10)`, `currency`, `collection_run_id`,
`ledger_entry_id NULL` (set when posted), `posted_at`, `created_at`.
Indexes: `(tenant_id, wallet_id, ledger_entry_id)` (unposted lines), `(tenant_id, reseller_id,
usage_date_utc)`, `(tenant_id, esim_id, usage_date_utc)`, `(ledger_entry_id)`.
CHECK: `charge_amount >= 0`, `cost_amount >= 0`.

**`service_stops`**: one per stop episode, per wallet (resellers and the house wallet).
`id`, `tenant_id`, `wallet_id`, `reseller_id NULL`, `status` (`stopping` \| `stopped` \| `restoring` \|
`restored`), `threshold`, `balance_at_stop`, `stopped_at`, `restore_requested_at`, `restored_at`,
`restore_trigger_ledger_id NULL`.

**`service_stop_packages`**: the resumable work list and the record of what the system blocked.
`id`, `tenant_id`, `service_stop_id`, `esim_package_id`, `yesim_package_id`, `state` (`to_block` \|
`blocked` \| `skipped` \| `to_unblock` \| `unblocked` \| `kept_admin_blocked`), `attempts`,
`last_error`, `next_attempt_at`, `blocked_at`, `unblocked_at`.
Unique `(service_stop_id, esim_package_id)`. Index `(tenant_id, state, next_attempt_at)`.

**`credit_alert_rules`**: `id`, `tenant_id`, `reseller_id NULL` (null = every reseller), `threshold
DECIMAL(14,4)`, `notify_reseller BOOL`, `extra_emails JSON`, `active`, `created_by_user_id`, timestamps.

**`credit_alert_states`**: once-per-crossing memory. `rule_id`, `wallet_id`, `armed BOOL`,
`last_fired_at`, `last_fired_balance`. PK `(rule_id, wallet_id)`. Fires when armed and balance ≤
threshold (then disarms); re-arms when balance > threshold.

No table for the overspend report: it reads `wallet_ledger` usage rows with `balance_after < 0`.

## 3. Settings

New (tenant settings, `settings.catalogue.ts`):

| Key | Default | Note |
|---|---|---|
| `usage_poll_interval_min` | 15 | |
| `usage_near_threshold_poll_interval_min` | 5 | |
| `usage_near_threshold_margin` | `10.00` | G5 |
| `usage_poll_concurrency` | 10 | capped by OPEN item 5 |
| `usage_yesterday_window_min` | 120 | minutes after 00:00 UTC in which yesterday is also asked |
| `usage_catchup_days` | 2 | one daily pass re-asks the last N days (≤ 6) for late records (G6) |
| `usage_poll_after_end_hours` | 48 | keep polling an eSIM this long after its last package ended (G6) |
| `usage_store_non_data` | true | |
| `usage_charge_non_data` | false | OPEN item 2 |
| `usage_cost_fallback_enabled` | true | OPEN item 1 |
| `default_stop_threshold` | `10.00` | admin only; reseller wallets |
| `house_wallet_stop_threshold` | `10.00` | admin only; house wallet (G3, confirm with the BA) |
| `default_sale_yesim_account_id` | null | OPEN item 4; admin only |
| `service_enforcer_rate_per_min` | 60 | below OPEN item 5 |

Env (code defaults, `docs/configuration.md`): `USAGE_BACKOFF_BASE_MS` (1000), `USAGE_BACKOFF_MAX_MS`
(60000), `USAGE_MAX_RETRIES` (5).

Removed: `waiting_plan_cancel_days`, `usage_rating_alert_days`, `usage_rating_finalise_days`,
`zone_price_spread_warning_ratio` (it sized holds). Kept: `default_reseller_markup_percent`,
`retail_markup_percent`, `house_wallet_low_balance_threshold`, `yesim_reconciliation_tolerance`.

## 4. Modules, jobs and endpoints

### 4.1 New

| Item | What it does |
|---|---|
| `src/usage-sources/usage-source.ts` | `UsageSource { collect(targets, days): AsyncIterable<UsageBatch> }`, `UsageRecordInput` (normalised record). |
| `src/usage-sources/per-esim.usage-source.ts` | `subscriberUsageOverPeriod` per eSIM by `subscriberId`, parallel with `usage_poll_concurrency`, back-off on 100, retry later on 18, flattens `usages[].subsPeriodUsages[].subsDailyUsages[]`. |
| `modules/usage` | `UsageCollectorService` (targets, run, store with skip-duplicates, roll-up), `UsageChargingService` (price each new record, write lines), `UsagePostingService` (per-wallet ledger row per run), `PricingService.chargeFor(record, wallet)`. Endpoints below. |
| `modules/reseller-service` | `ServiceThresholdService` (after posting / top-up / adjustment: stop or restore), `ServiceEnforcerService` (works through `service_stop_packages` within the rate limit). |
| `modules/credit-alerts` | Rules CRUD and evaluation after every balance change. |
| `jobs/usage-collect.job.ts`, `jobs/service-enforcer.job.ts`, `jobs/yesim-account-sync.job.ts` | Schedules as in BUILD_SPEC §7; each runnable from `scripts/`. |

Endpoints (all scoped by `ScopeService`):

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/usage/charges` | `usage:view` | filters `from,to,esimId,iccid,country,operatorId,resellerId (admin)`; `groupBy=esim\|day\|country\|network\|none`. Cost, markup, discount, margin only with `profit_reports:view` |
| GET | `/usage/charges/export.csv` | `usage:view` | same filters and field rule |
| GET | `/usage/records` | admin/staff `usage:view` | raw records incl. uncharged types and `needs_review` |
| POST | `/usage/records/:id/resolve` | admin | price a `needs_review` record (note required, audited) |
| GET | `/usage/runs`, `/usage/runs/:id` | admin/staff | collection run history |
| POST | `/usage/collect` | admin | run collection now (optionally for one eSIM) |
| GET | `/wallets/:id/transactions` | `transactions:view` | top-ups, adjustments, usage grouped `?group=run\|day` |
| GET | `/wallets/:id/transactions/:ledgerId/lines` | `transactions:view` | charge lines behind a usage row |
| POST | `/wallets/:id/topups` | admin | top-up recorded by an admin; receipt |
| POST | `/wallets/:id/adjustments` | admin | signed amount, reason required |
| GET/POST/PATCH/DELETE | `/credit-alert-rules` | admin (`alerts:manage`) | |
| GET | `/wallets/:id/service` | admin/staff `wallets:view`; reseller own | state, threshold, current stop, package progress (reseller and house wallets) |
| POST | `/wallets/:id/service/retry` | admin | requeue failed block/unblock rows |
| GET | `/reports/overspend` | `profit_reports:view` | |
| GET | `/yesim/accounts`, POST `/yesim/accounts/sync` | `yesim_connection` | groups with `packageOnly` warning |

### 4.2 Changed

| Item | Change |
|---|---|
| `src/suppliers/yesim/errors.ts` | Sale outcome per new rule: any status error = definite failure; "no answer" = uncertain. Detect the nginx HTML 403 (non-JSON 403) as "IP not whitelisted" with the office hint. Retry classes for 100 and 18. |
| `src/suppliers/yesim/yesim.client.ts` | Phase 2 limiter: per tenant, back-off on 100, honours `usage_poll_concurrency`. |
| `src/suppliers/yesim/discovery.ts`, `scripts/tenant-supplier.ts` | No longer require `--account` with several groups: all groups are listed; `--account` sets the default sale group. (No platform schema change: G11.) |
| `modules/resellers` | DTO/presenter: `saleYesimAccountId` (admin only). Wallet stop threshold and service state are on the wallet endpoints. |
| `modules/settings/settings.catalogue.ts` | §3 above. |
| Orders flow (Phase 3, not yet built) | Sale gate instead of hold reservation; new outcome rule; sale group per reseller. |
| Reconcile (Phase 3) | Add-plan check via `listSubscriberPrepaidPackages` (V1 or V2: G1). |
| `billingVerify` | New invariants (BUILD_SPEC §7). |
| Dashboard/reports (Phase 4) | Read `usage_daily` and charge lines; profit and Yesim cost from lines; reconciliation from `reseller_cost`. |
| Documents (Phase 5) | Receipt for every top-up (both sources); statements without holds/outstanding. |

### 4.3 Removed from the design (never built)

`usageMeter`, `usageSync`, `usageRating`, `usagePosting`, `fundingQueue`, `waitingPlanExpiry`,
`PackageStateEnforcer`, hold exhaustion/refill, estimated charges, re-pricing (`POST
/usage/charges/:id/reprice`), `GET /usage/unpriced` (replaced by `/usage/records?chargeStatus=needs_review`),
`OUTSTANDING_BALANCE` / `ACTIVATION_REQUIRES_FUNDS` errors, the plan-form hold preview and spread warning.

## 5. How charging works

The full design is [billing.md](billing.md) §6–§8. In short, per run:
1. **Targets:** eSIMs with an active, started package, plus those ended within 48 h; near-threshold passes
   only for wallets within the margin; back-fill for packages first seen started; daily catch-up.
2. **Fetch** through `UsageSource`.
3. **Per eSIM, one transaction:** insert new records (charge line, revision 0); for a known key with a larger
   quantity or cost, store the new values, write a revision and a charge line for the cost difference;
   smaller values are only logged; update `usage_daily`.
4. **Post per wallet, one transaction:** one `usage_charge` ledger row = −round(Σ unposted lines, 6),
   `balance` updated with a single update, lines stamped. Unposted lines from a crash go into the next run.
5. **After posting:** credit alert rules; stop check (`balance < threshold`) for reseller and house wallets.
6. **After a top-up or adjustment:** restore check; unblock only system-blocked packages (started or not),
   never an admin-blocked one.

## 6. Code and files to delete or rewrite

| File | Action |
|---|---|
| `prisma/tenant/raw-sql/phase3_money_selling.sql` | Remove hold/usage-charge/wallet-amount CHECKs; add ledger reason CHECK, charge-line CHECKs. |
| `test/db/wallet-concurrency.db-spec.ts` | Rewrite: parallel usage postings, top-ups and adjustments on one wallet; balance = Σ ledger; no line posted twice. |
| `test/db/mysql-verification.db-spec.ts` | Replace the two phase-3 hold/wallet cases with the new CHECKs and the usage-record unique key. |
| `docs/schema-tenant.prisma`, `scripts/build-tenant-schema.js` | §2 changes; `PHASE_MODELS` updated. |
| `src/modules/settings/settings.catalogue.ts` (+ its tests) | §3. |
| `docs/billing.md` | **Done (step 1):** rewritten for the credit model. |
| `docs/schema-tenant.md`, `docs/architecture.md`, `docs/endpoints.md`, `docs/permissions.md`, `docs/configuration.md`, `docs/CONVENTIONS.md`, `docs/TASKS.md`, `docs/live-test-plan.md` | Remove hold content; add the new parts; live-test steps for OPEN items 1, 3, 5 and gaps G8, G12. |
| `docs/decisions.md` | **Done (step 1):** D102–D110 added; superseded: D2, D24, D25, D46, D47, D50, D51, D53, D72, D73, D74, D78, D82, D83, D84; amended: D1, D3, D5, D7, D8, D9, D12, D16, D27, D40, D42, D43, D63, D64, D67, D75, D81, D88, D97, D98, A19. |
| `docs/open-questions.md` | Add the open items and gaps below; drop B7, B9, A-REPRICE, Y14 (answered: no bulk), Y17. |
| `postman/esim-platform.openapi.json` | Regenerate (`npm run docs:openapi`) once endpoints exist. |

## 7. Open items (not decided; each is a setting or a marked TODO)

| # | Item | Handled as until answered |
|---|---|---|
| 1 | Is `resellerCost` filled in for usage inside a prepaid package (`resellerPrepaidPackageQty` > 0)? | Fallback to price list €/MB × quantity, logged on the line + alert; setting `usage_cost_fallback_enabled` |
| 2 | Should non-data usage ever be charged? (BA) | Stored, not charged: `usage_charge_non_data = false` |
| 3 | Can a free, never-used eSIM be sold by `subscriberId`? | `account` mode stays default; `pool` mode ready behind `SALE_ESIM_SELECTION` |
| 4 | Which Yesim account (eSIM group) do new sales draw from? | Per-reseller `sale_yesim_account_id`, tenant default `default_sale_yesim_account_id`; sale refused with a clear error if neither is set |
| 5 | Yesim production rate limit before error 100 | `usage_poll_concurrency` 10 + back-off; `service_enforcer_rate_per_min` |
| 6 | Will the reseller on the separate OCS dashboard move into this platform, and how? | Not designed; TODO |
| 7 | Does Yesim offer CDR files (`cdrFolder` in `getResellerInfo`) or any bulk usage feed? | `PerEsimUsageSource`; the interface allows a bulk source later |
| 8 | **Confirm with the BA:** the house wallet follows the same stop rule as resellers (G3) | Built that way; threshold `house_wallet_stop_threshold` (€10) |
| 9 | Does Yesim confirm error 18 on a sale as "not processed"? (G2) | Error 18 stays uncertain (`needs_check`) |

## 8. Gap decisions (2026-12-09)

| # | Gap | Decision |
|---|---|---|
| G1 | V2 asked for `listSubscriberPrepaidPackages`, D97 says V1 only | **V1**; revisit V2 when recurring plans are added (D109) |
| G2 | Error 18 on a sale | Stays **uncertain** until Yesim confirms it (D108; open item 9) |
| G3 | House wallet vs post-paid usage | **Same stop rule as resellers**, own threshold setting, same mechanism; confirm with the BA (D103, D107; open item 8) |
| G4 | Sales while stopped | One rule: **no new sale or added plan while credit is below the stop threshold** (D103) |
| G5 | "Close to the threshold" | Margin setting, €10 above the threshold (D107) |
| G6 | Late records, late start detection | Poll 48 h after the last package ends; back-fill when a package is first seen started; daily catch-up pass (D106) |
| G7 | Plan-level discount attribution | The package active at `usageDateUtc`; none or several -> reseller-level discount (D105) |
| G8 | Same key, changed values | Larger quantity or cost: store the new values and **charge only the difference**; log every change (`usage_record_revisions`). Smaller only: logged, not credited (no refunds) (D106) |
| G9 | Not-yet-started packages on stop | **Blocked too**; unblocked on restore when system-blocked (D107) |
| G10 | Precision | Records and charges at **10 decimals**; one ledger row per wallet per run at **6 decimals**, the run linked for drill-down (D104, D105) |
| G11 | Platform account column | Kept as the discovered default group; no platform schema change (D110) |
| G12 | Missing `sessionId` | Hash of the empty string in the key (D106) |

## 9. Stage B order of work (after approval)

1. Docs: decisions D102, billing.md rewrite, schema-tenant.md/.prisma, raw SQL, open questions, TASKS.
2. DB verification tests rewritten (`npm run test:db`).
3. Settings catalogue and reseller fields (Phase 1 code that exists today).
4. Yesim error classification, nginx 403, discovery change, `yesim_accounts` sync.
5. Then the phase work as listed in BUILD_SPEC §12 (Phase 2–4), with unit tests for the usage source
   (fixture from API_V1.md §6.2.1), exactly-once charging, posting after a crash, once-per-crossing alerts,
   stop/restore that never lifts an admin block, and resumable enforcement.
