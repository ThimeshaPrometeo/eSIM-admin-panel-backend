# Billing: prepaid credit, usage per record

Design for **D102–D110** (2026-12-09), on top of what stays in force:
- **D26** ("top-up" = wallet, "add plan" = package on an eSIM) and **D27** (activation options);
- **D42** (single updates, never read-then-write);
- **D45** (1 MB = 1,048,576 bytes), **D52** (direct customers pay outside the platform);
- **D64** (Yesim cost tracking), **D66** (top-up request policy);
- **D75** (networks without a data price are blocked), **D76** (markup per reseller), **D77** (discounts),
  **D79** (retail markup), **D80** (plan price display), **D85** (price list synced from Yesim's API);
- **D88** (documents built from usage charges).

Read [decisions.md](decisions.md) first. Items marked **OPEN** are not decided: each is a setting or a marked
TODO, listed in §19.

## 1. The model in one page

- We have **one Yesim OCS platform and one set of credentials**. Yesim charges **all usage**, our resellers'
  customers included, to **our main balance**, and stops service only when that balance is empty (D102).
- Our platform therefore:
  1. **collects usage per eSIM** (every 15 minutes by default),
  2. **charges each wallet** for its eSIMs' usage, at Yesim's cost plus that reseller's markup, less their
     discount,
  3. **shows resellers exactly how their credit was used**,
  4. **stops a wallet's service** when its credit falls below its stop threshold, and restores it after a
     top-up.
- **Wallets are prepaid credit.** What a reseller pays becomes credit; all their eSIMs draw from it. The
  **house wallet** pays for our direct sales the same way, at our cost.
- **No holds.** Nothing is reserved when a plan is sold. There is no funding queue, no awaiting-funds plan, no
  refill hold, no outstanding amount and no estimated charge (D103).
- **Sale gate:** no new sale or added plan while the seller's credit is below their stop threshold (D103).
- **No refunds**, ever. **Ledger rows are permanent.**
- Markup per reseller in the platform **replaces the manual price sheet** we used to send Yesim.

## 2. Terms and invariants

| Term | Meaning |
|---|---|
| **Balance** | A wallet's credit: the sum of its ledger rows. Can go below zero (§8.5) |
| **Usage record** | One item of Yesim's `subsDailyUsages[]`: one session's usage of one type on one day, with Yesim's cost (`usage_records`) |
| **Record revision** | Yesim returned a known record with different quantity or cost (`usage_record_revisions`, §6.6) |
| **Charge line** | What we charge a wallet for one record, or for the increase on an updated record (`usage_charge_lines`) |
| **Collection run** | One `usageCollect` pass (`usage_collection_runs`) |
| **Usage charge** | The ledger row that debits a wallet for the run's charge lines: one per wallet per run |
| **Top-up** | Real money into a wallet; has a receipt (§5) |
| **Adjustment** | An admin correction, up or down, with a reason; no receipt (§5) |
| **Stop threshold** | The credit below which a wallet's service is stopped and its sales refused (§8) |
| **System block** | A package the platform blocked at Yesim because of a stop; only these are unblocked on restore |

Invariants (DB constraints plus the nightly `billingVerify` job):
- `wallets.balance = Σ wallet_ledger.amount` for the wallet.
- Every chargeable record's stored cost equals the sum of the `cost_amount` of its charge lines (a record is
  never charged twice, and an increase is charged once).
- Every posted line belongs to exactly one `usage_charge` ledger row; that row's amount is minus the sum of
  its lines, rounded half-up to 6 decimals (§7.3).
- At most one `usage_charge` ledger row per (wallet, run) (unique key).
- Ledger rows are never updated or deleted (repository rule plus MySQL triggers).
- A package in `service_stop_packages` with state `blocked` is blocked at Yesim (checked against Yesim).

## 3. Pricing

### 3.1 Inputs

| Input | Where | Who sets it |
|---|---|---|
| **Our cost** | `usage_records.reseller_cost` (Yesim's `resellerCost`, EUR) | Yesim, on every record |
| **Fallback €/MB** | `price_list_rates` (current price list version), by network | Yesim, synced from the API (§12) |
| **Reseller markup %** | `reseller_profiles.markup_percent`; new resellers get `default_reseller_markup_percent` | **Admin only**, audit-logged, applies to records charged after the save (D76) |
| **Discount %** | `discounts`: per reseller, optionally per plan; most specific wins (D77) | Admin |
| **Retail markup %** | `retail_markup_percent`: suggested retail amount for direct sales (D79) | Admin |

### 3.2 Formula

```
cost      = record.resellerCost                                  (EUR, 10 decimals)
reseller  : charge = cost × (1 + markup_percent / 100) × (1 − discount_percent / 100)
house     : charge = cost                                        (no markup, no discount)
```

- **Charged at collection time** with the markup and discount in force then; every line records them.
- `PricingService.chargeFor(record, wallet)` is the only code that applies the formula.
- **Plan-level discounts:** a record's plan is the eSIM's package that was active at `usageDateUtc`. If no
  package or several packages were active then, the reseller-level discount applies (D105).
- **Precision:** records and lines store cost and charge at **10 decimals** (`DECIMAL(24,10)`). Balances
  and ledger amounts are stored at **6 decimals** (`DECIMAL(18,6)`). Everything is shown at 2.

### 3.3 Cost inside a prepaid package (OPEN)

To verify on the live test account: is `resellerCost` filled in for usage inside a package
(`resellerPrepaidPackageQty` > 0)? Until it is (setting `usage_cost_fallback_enabled`, default on):
- a **chargeable** record with `resellerCost = 0` and `quantity > 0` is costed from the price list: the
  record's network €/MB × `quantity / 1,048,576`;
- the line gets `cost_source = price_list_fallback` with the €/MB and price-list version used, and an admin
  alert `usage_cost_fallback` is raised (once per day, with a count);
- if the network has **no price** either, the record is **not charged 0**: `charge_status = needs_review`,
  alert `usage_needs_review`. An admin prices it (`POST /usage/records/:id/resolve`, note required, audited)
  and it is charged in the next run.

### 3.4 What each viewer sees

- **Resellers and assistants:** their own charges only. Never our cost, any markup % (their own included,
  D81's A-MKUP reading) or margin.
- **Admins (and staff with `profit_reports:view`):** cost, markup, discount, charge and margin on every line.
- **Plan prices** are shown as a per-MB range across the zone's priced networks plus a typical (median),
  per viewer (D80), from the price list. They are a guide: the charge comes from each record's cost.

## 4. Wallets and the sale gate

- One wallet per reseller and one **house wallet** per tenant (`wallets`, unique per owner).
- Columns that matter: `balance`, `stop_threshold` (null = tenant default, §8.1), `service_state`
  (`active`, `stopping`, `stopped`, `restoring`), `service_state_at`.
- **Sale gate** (new eSIM and add plan, D103):

  ```
  refuse (409 INSUFFICIENT_CREDIT) when  balance < effective_stop_threshold  OR  balance <= 0
  ```

  It is checked with the other pre-checks, before anything is written, and again inside the order
  transaction as a conditional read of the wallet row. Nothing is reserved; money moves only when usage is
  collected.
- The house wallet follows exactly the same rule and the same stop mechanism (**to confirm with the BA**).

## 5. Top-ups and adjustments

### 5.1 Top-up (real money)

Two ways in, one result: a `topup` ledger row (+X), a receipt, then a restore check (§8.4).
- **Reseller request:** a reseller (or assistant) creates a `topup_requests` row; admin or finance staff
  approve or reject it (D66). Approval, in one transaction: claim the request (`pending` -> `approved`,
  conditional update), insert the ledger row, `UPDATE wallets SET balance = balance + X`, write
  `balance_after`.
- **Recorded by an admin:** `POST /wallets/:id/topups` (reseller or house wallet), for money received outside
  a request. It is stored as an already-approved `topup_requests` row with `source = admin_recorded`, then
  booked the same way.
- **Receipt:** every top-up gets a receipt (`RCP`), issued in the same transaction from Phase 5 (A17).

### 5.2 Adjustment (correction)

- `POST /wallets/:id/adjustments`: admin only, signed amount, **reason required** (stored on the ledger row,
  CHECK), audit-logged, **no receipt**.
- Used for compensation or to fix a mistake. A negative adjustment can take the balance below zero (it is a
  correction, not a sale).
- A positive adjustment runs the restore check (§8.4).

### 5.3 The ledger

| `type` | Sign | Reference |
|---|---|---|
| `topup` | + | `topup_request` |
| `adjustment` | ± | `manual` (reason required) |
| `usage_charge` | − | `usage_collection_run` |

Rows are permanent. A wrong row is corrected by a new adjustment that references it in its reason.

## 6. Usage collection

### 6.1 Usage source

```ts
interface UsageSource {
  readonly kind: 'per_esim' | 'bulk';
  collect(tenantId: number, targets: UsageTarget[], days: UtcDay[]): AsyncIterable<UsageBatch>;
}
// UsageBatch = { esimId, subscriberId, ok: true, records: UsageRecordInput[] } | { esimId, ok: false, error }
```

- **`PerEsimUsageSource`** (now): one `subscriberUsageOverPeriod` call per eSIM, `subscriber: {
  subscriberId }`, `period: { start, end }` covering the requested days (at most 7, both included). It
  flattens `usages[].subsPeriodUsages[].subsDailyUsages[]` into normalised records.
- A **bulk source** (CDR files or a bulk API, if Yesim offers one: OPEN) implements the same interface. The
  charging, wallets and pages read only `UsageRecordInput`, so swapping sources touches nothing else.

### 6.2 Which eSIMs are polled

- eSIMs with a package that is **active and has started** (`esim_packages.started_at` set), per
  `packageSync`;
- eSIMs whose **last package ended less than `usage_poll_after_end_hours`** (default 48) ago, for late
  records;
- not stock, not unused, not longer-expired eSIMs.

`packageSync` runs every few hours and after each sale; a usage webhook polls its eSIM at once.

### 6.3 Which days are asked

| Pass | Days |
|---|---|
| Scheduled (every `usage_poll_interval_min`, default 15) | today; also yesterday during the first `usage_yesterday_window_min` (default 120) after 00:00 UTC |
| Near threshold (every `usage_near_threshold_poll_interval_min`, default 5) | same as scheduled, only eSIMs of wallets close to their threshold (§8.2) |
| Back-fill | when a package is first seen started: every day from its start, at most 7 days back |
| Daily catch-up | once a day: the last `usage_catchup_days` (default 2) days for every polled eSIM |
| Webhook / manual | today (manual may name days, at most 7) |

### 6.4 Rate limits and errors

- Calls run in parallel up to `usage_poll_concurrency` (default 10), through the per-tenant Yesim limiter.
- **Error 100** (too many requests): exponential back-off (`USAGE_BACKOFF_BASE_MS`, capped at
  `USAGE_BACKOFF_MAX_MS`), retried up to `USAGE_MAX_RETRIES`; the limiter also slows the whole run.
- **Error 18** (timeout): the eSIM is retried later in the run, or in the next run.
- Other errors: recorded on the eSIM (`usage_poll_error`, `usage_poll_failures`) and on the run; after
  repeated failures an admin alert `usage_collection_failing`.
- Yesim's production rate limit before error 100 is **OPEN**.

### 6.5 Exactly once

- Key: `(tenant_id, yesim_subscriber_id, session_key, usage_date_utc, usage_type)`, unique, where
  `session_key` = SHA-256 of `sessionId` (the empty string when Yesim sends none).
- A record with a new key is inserted and, if chargeable, charged once (§7.1).
- A record with a known key and the same values is ignored (counted as unchanged on the run).

### 6.6 Updated records

When a known key comes back with **different values**:
- **Larger quantity or larger cost:** the record's stored `quantity` and `reseller_cost` are updated to the
  larger values, and a **new charge line for the difference in cost** is written (cost delta × the markup
  and discount in force now). If the cost comes from the fallback (§3.3), the delta is the fallback cost of
  the new quantity minus what was charged.
- **Only smaller values:** nothing is credited back (no refunds) and the stored values stay.
- **Every case is logged** in `usage_record_revisions` (old and new quantity and cost, the run, the line it
  produced), and counted on the run, so admins can see how often Yesim updates records.

### 6.7 Usage types

- Charged by default: **33 (data)** only.
- Other types (1 MOC, 15 MTC, 21 MO-SMS, 22 MT-SMS, 40 MOC VoIP, 41 MTC VoIP) are **saved** when
  `usage_store_non_data` is on (default) with `charge_status = not_charged_type`, and charged only if
  `usage_charge_non_data` is turned on. Whether they should ever be charged is **OPEN** (BA).

### 6.8 Stored, never fetched at page load

Every record (with its raw JSON), revision and charge line is saved in the tenant database, and `usage_daily`
keeps a per-eSIM daily roll-up. **No usage or credit page calls Yesim.**

## 7. Charging and posting

### 7.1 Per eSIM (one transaction per batch)

```
for each record in the batch:
  insert ... on duplicate key: compare -> unchanged | revised (§6.6)
  new and chargeable   -> charge line (cost, markup, discount, charge; ledger_entry_id null)
  revised with increase -> charge line for the difference + usage_record_revisions row
  not chargeable        -> charge_status not_charged_type | needs_review | (house: charged at cost)
update usage_daily for the touched (eSIM, day, type, network)
```

The wallet charged is the eSIM's owner at collection time: the reseller's wallet, or the house wallet for a
direct-sale eSIM.

### 7.2 Per wallet (end of run, one transaction per wallet)

```
lines = charge lines of this wallet with ledger_entry_id IS NULL
sum   = Σ lines.charge_amount                     (10 decimals)
amount = −round_half_up(sum, 6)
insert wallet_ledger (type usage_charge, reference usage_collection_run = this run, amount, balance_after)
UPDATE wallets SET balance = balance + amount WHERE id = ?        (single update, D42)
UPDATE usage_charge_lines SET ledger_entry_id = ?, posted_at = now WHERE id IN (lines) AND ledger_entry_id IS NULL
```

- If a crash leaves lines unposted, the next run posts them with its own ledger row.
- A zero sum writes no ledger row.

### 7.3 Rounding

Each ledger row rounds its sum once, half-up to 6 decimals, so the difference per row is at most
€0.0000005. `billingVerify` compares each ledger row with its lines to that tolerance.

### 7.4 After posting

For each wallet whose balance changed: credit alert rules (§9), then the stop check (§8.3).

## 8. Stop thresholds, stopping and restoring

### 8.1 Thresholds

| Wallet | Threshold |
|---|---|
| Reseller | `wallets.stop_threshold`, or the tenant setting `default_stop_threshold` (default **€10**) |
| House | `wallets.stop_threshold`, or `house_wallet_stop_threshold` (default **€10**; confirm with the BA) |

Thresholds are never negative. Admins set them (audit-logged).

### 8.2 Polling close to the threshold

A wallet is **close** when `balance < threshold + usage_near_threshold_margin` (default €10). Its eSIMs get
the near-threshold pass every `usage_near_threshold_poll_interval_min` (default 5).

### 8.3 Stopping

When `balance < threshold` and `service_state = active`, in one transaction:
1. `service_state` -> `stopping`; a `service_stops` row (threshold, balance at stop);
2. one `service_stop_packages` row per package of the wallet that is **active or not yet started** and not
   already blocked, state `to_block`;
3. alert + notifications (email and in-app) to the reseller and admins: `wallet_service_stopped`.

`serviceEnforcer` (every minute and on demand) then calls `modifySubscriberPrepaidPackageStatus`
`active: false` for each `to_block` row within `service_enforcer_rate_per_min`. Success: row `blocked`,
package `system_blocked = true`. Failure: `attempts + 1`, `next_attempt_at` with back-off; after repeated
failures `service_enforcer_failing`. When no `to_block` rows remain, the wallet is `stopped`.

A package sold or seen started while the wallet is `stopping` or `stopped` gets its own `to_block` row
(the sale gate normally prevents the sale, but an order in flight can still complete).

### 8.4 Restoring

After every top-up and positive adjustment (and after a negative adjustment, for the stop check), if the
wallet is `stopping` or `stopped` and `balance > threshold`:
1. `service_state` -> `restoring`;
2. every row in state `blocked` becomes `to_unblock`, **except** packages with `admin_blocked = true`
   (`kept_admin_blocked`); rows still `to_block` become `skipped`;
3. `serviceEnforcer` unblocks them (`active: true`); package `system_blocked = false`;
4. when none remain, the stop is `restored`, the wallet `active`, and `wallet_service_restored` is sent.

**Never unblocked by the system:** a package an admin blocked manually, before or during the stop.

### 8.5 Overspend

Usage collected between runs can take a balance below zero before the stop takes effect. That is money we
paid Yesim. The **overspend report** lists every `usage_charge` ledger row with a negative `balance_after`:
wallet, run, how far below zero. The next top-up covers it, since the balance simply starts lower.

## 9. Credit alert rules

- `credit_alert_rules`: a threshold amount for one reseller or for all (`reseller_id` null), who is told (the
  reseller, extra emails), active flag. Admin only.
- `credit_alert_states` per (rule, wallet): `armed`. After every balance change:
  - armed and `balance <= threshold` -> send the email and in-app notification, disarm;
  - disarmed and `balance > threshold` -> re-arm.
- So **each threshold fires once per crossing**.

## 10. Selling

The flow is BUILD_SPEC §6 "Assigning a plan". For billing it means:
- the sale gate (§4) is a pre-check; the order transaction moves no money;
- **outcome (D108):** any Yesim error answer except 18 = failed; "no answer" and error 18 = `needs_check`,
  resolved by reconcile (V1 `listSubscriberPrepaidPackages` for add plan, D109);
- a failed or unclear sale costs the seller nothing, because nothing is charged until usage is collected;
- the sale draws from the reseller's sale group, or the tenant default (OPEN, D110).

## 11. Admin package actions

| Action | Billing effect |
|---|---|
| Block / unblock (D3) | `esim_packages.admin_blocked` set or cleared; a service restore never lifts an admin block |
| Limits, extend expiry | None (no hold) |
| Delete package / clean / END_OF_LIFE | None; usage already collected stays charged |

## 12. Price list sync (D33, D75, D85)

Yesim maintains the prices; we **sync them from the API**. There's no file upload.
1. **`priceListSync`** (daily after `catalogSync`, and `POST /price-lists/sync` for admins):
   `listResellerTariff {resellerId}` -> our tariff (`roamingplanid`); `listTariffRule <roamingplanid>` -> one
   rule per network: `datarate` (€/MB), currency, `active`, TADIGs, MCC-MNC, country. Voice/SMS rates are
   ignored.
2. Each rule is stored raw (`price_sync_rows`) and matched to a **network** (`operators`, by TADIG / network
   ID). A network that's missing, inactive or has no data rate is **blank**: it becomes blocked (D75).
3. Unchanged prices: recorded as `unchanged`, no new version. Changed: the next `price_list_versions` with
   `price_list_rates`, and admins get `price_list_changed` with new / changed / removed / blank networks and
   active plans whose zone now contains blocked networks.
4. No markup in the price list (markup is per reseller). Resellers download **their own** prices
   (`csv`/`xlsx`/`pdf`), never Yesim's cost.

Used for: coverage pages, plan price ranges (D80), reseller price lists, the cost fallback (§3.3), and
blocking networks. `docs/reference/PriceList.csv` is the layout reference and test fixture.

## 13. Zones and unpriced networks (D75)

- A network with a blank data price may not be in any zone used by our plans; new zones are created with
  `createLocationZone` using only priced networks' TADIGs (`zones.created_by_us`).
- A plan can be activated only if every network in its zone has a price (409 `ZONE_HAS_UNPRICED_NETWORKS`).
- After a new price list, active plans whose zone now has blocked networks raise `zone_unpriced_networks`
  and their new sales are blocked until moved to a clean zone.
- Usage itself is priced from Yesim's cost, so a blank price only matters for the fallback (§3.3).

## 14. Documents (D88)

- **Receipt** per top-up (both sources). Adjustments get none.
- **Usage invoice** per wallet and period: the period's charge lines, grouped per eSIM and day.
- **Monthly statement** per wallet: opening balance, top-ups, adjustments, usage charges (per run or day,
  with per-eSIM detail), closing balance.
- **Credit note:** corrections only. Tax wording is a tenant setting.

## 15. Yesim cost tracking and reconciliation (D64)

Admin only, module `profit_reports`.
- **Yesim cost** per period, per eSIM, wallet, reseller, country and network: Σ `cost_amount` of the lines
  (plus uncharged records' cost, shown separately).
- **Profit** = Σ `charge_amount` − Σ `cost_amount` on reseller-wallet lines. House-wallet lines show cost next
  to the orders' recorded `retail_amount`.
- **Reconciliation:**

  ```
  implied balance = opening entry + Σ payments to Yesim + Σ corrections
                  − Σ reseller_cost of every collected record since the opening entry (charged or not)
  difference      = live balance (getResellerInfo.balance) − implied balance
  ```

  `supplier_balance_entries` (admin-entered, never edited) and `supplier_balance_snapshots` (daily and on
  view). Flagged above `yesim_reconciliation_tolerance` (default `1.00`), alert `yesim_balance_mismatch`.
  Usage not yet collected makes the live balance slightly lower than implied.

## 16. Reports and pages

| Page | Who | Content |
|---|---|---|
| **Credit usage** | reseller, assistant (`usage:view`) | charges per eSIM, day, country and network: MB, charge; filters; CSV |
| **Admin credit usage** | admin/staff | the same for every wallet, plus cost, markup, discount, margin |
| **Wallet transactions** | `transactions:view` | top-ups, adjustments, usage grouped per run or per day, expandable to lines |
| **Overspend** | `profit_reports:view` | §8.5 |
| **Record revisions** | admin | §6.6 counts and list |
| **Service status** | admin; reseller own | wallet state, threshold, current stop and its packages |

## 17. Tables (tenant DB)

Definitions: [schema-tenant.md](schema-tenant.md).

| Table | Purpose |
|---|---|
| `wallets` | `balance` `DECIMAL(18,6)`, `stop_threshold`, `service_state` |
| `wallet_ledger` | `topup`, `adjustment` (reason), `usage_charge` (run); permanent |
| `topup_requests` | requests and admin-recorded top-ups (`source`) |
| `usage_collection_runs` | one per run, with counts |
| `usage_records` | every record, unique key §6.5, cost at 10 decimals, `charge_status` |
| `usage_record_revisions` | every change Yesim made to a known record |
| `usage_charge_lines` | cost, markup, discount, charge (10 decimals), cost source, ledger row |
| `usage_daily` | per-eSIM daily roll-up for dashboards |
| `service_stops`, `service_stop_packages` | stop episodes and the resumable block/unblock list |
| `credit_alert_rules`, `credit_alert_states` | alerts, once per crossing |
| `esim_packages.admin_blocked`, `system_blocked`, `started_at` | block ownership, poll targeting |
| `yesim_accounts` | eSIM groups with `package_only` |
| `price_syncs`, `price_sync_rows`, `price_list_versions`, `price_list_rates` | Yesim €/MB per network |
| `supplier_balance_entries`, `supplier_balance_snapshots` | reconciliation |
| `orders`, `sale_caps`, `sales_daily_counters` | selling, no money columns besides `retail_amount` |

## 18. Jobs

| Job | Schedule | Does |
|---|---|---|
| `usageCollect` | every `usage_poll_interval_min` (15); near-threshold pass every 5; daily catch-up | §6, §7, then §8.3 and §9 |
| `serviceEnforcer` | every minute and on demand | §8.3, §8.4 |
| `packageSync` | every few hours and after sales | package states, `started_at`, poll targets |
| `yesimAccountSync` | daily and on demand | `yesim_accounts`, `packageOnly` warning |
| `priceListSync` | daily | §12 |
| `supplierBalanceSnapshot` | daily | §15 |
| `billingVerify` | daily | §2 invariants |

## 19. Settings and open items

| Setting | Default | Note |
|---|---|---|
| `usage_poll_interval_min` | 15 | |
| `usage_near_threshold_poll_interval_min` | 5 | |
| `usage_near_threshold_margin` | 10.00 | |
| `usage_poll_concurrency` | 10 | Yesim's production limit is OPEN |
| `usage_yesterday_window_min` | 120 | |
| `usage_catchup_days` | 2 | |
| `usage_poll_after_end_hours` | 48 | |
| `usage_store_non_data` | true | |
| `usage_charge_non_data` | false | OPEN (BA) |
| `usage_cost_fallback_enabled` | true | OPEN (cost inside packages) |
| `default_stop_threshold` | 10.00 | admin only |
| `house_wallet_stop_threshold` | 10.00 | admin only; confirm with the BA |
| `default_sale_yesim_account_id` | none | OPEN (D110); admin only |
| `service_enforcer_rate_per_min` | 60 | |

Open items: cost inside prepaid packages; charging non-data usage; selling a free eSIM by `subscriberId`;
which group new sales draw from; Yesim's production rate limit; moving the reseller now on a separate OCS
dashboard; CDR files or a bulk usage feed; the house-wallet stop rule (BA). Tracked in
[open-questions.md](open-questions.md).
