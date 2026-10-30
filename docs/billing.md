# Billing: per-MB charging with holds

Design for:
- **D24** (billing) and **D25** (frequent usage sync, grouped ledger charges);
- **D26** ("top-up" = wallet, "add plan" = package on an eSIM) and **D27** (activation options);
- **D42** (conditional updates);
- **D45–D54** (answers and BA defaults of 2026-10-28; D54 superseded by D88);
- **D63** (agreed readings), **D64** (Yesim cost tracking), **D67** (Yesim answers Y12, Y13);
- **D72–D80** (hold sizing, hold exhaustion, unpriced networks, per-reseller markup and discounts, price
  formula, retail markup, price display);
- **D81–D85** (agreed readings, estimated charges, late per-network reports, spread warning, price sync from
  Yesim's API) and **D88** (documents based on per-MB usage charges).

Read [decisions.md](decisions.md) first. Rules marked **(default, awaiting BA)** are working defaults (D50–D53):
each sits in one service or setting. Prices are Yesim's €/MB per network, synced from Yesim's API (D85).

## 1. The model in one page

- Yesim charges **us** per MB used, after usage, at a price **per network**. We charge **resellers** per MB
  used, after usage, at **their own price per network**: Yesim €/MB × (1 + reseller markup) × (1 − discount)
  (D78). The house wallet (our direct sales) pays our Yesim cost.
- Every assigned plan (a new eSIM's first plan, or "add plan") gets a **hold** on the buyer's wallet:
  - by default, **plan data × the highest price** (for that buyer) **among the networks in the plan's zone**;
  - an admin can set a per-plan **hold override** instead (D72).
- Usage is metered about every 15 minutes:
  - it's charged **provisionally at the zone's highest price** against the hold, shown as **"estimated"**
    (D82);
  - it's **re-priced per network** once Yesim's daily usage report arrives, which makes it final;
  - a late report keeps the day estimated: admins are alerted after 2 days, and only after 7 days is the day
    finalised at the zone's highest price (re-priceable later, D83);
  - final charges are posted to the ledger once a day, one row per plan per day.
- When the charged cost **reaches the hold**, the plan is **blocked automatically**. It's unblocked when the
  wallet can fund a **new (refill) hold** (D73).
- When the plan ends, the last usage is charged and **the rest of the hold is released**.
- **Not enough available balance** (D46):
  - **add plan:** the plan is **not created at Yesim**; it waits as `awaiting_funds`;
  - **new eSIM:** only **first use** activation, and the plan is blocked at once.

  Waiting plans are funded **oldest first, skipping ahead** to the next that fits (D50).
- **Networks without a Yesim data price are blocked** (D75). They're kept out of our zones, and usage on
  them is **never charged 0**: it's flagged for admin review.
- **No refunds**, ever. **No wallet ever goes negative.** Usage that can't be covered becomes an
  **outstanding amount**, taken first from the next top-up; new plan orders are refused meanwhile (D47, D63).
- **Every balance and counter change is a single conditional update** (D42).

## 2. Terms and invariants

| Term | Meaning |
|---|---|
| **Balance** | Money in the wallet: the sum of its ledger rows |
| **Hold** | A reservation for an assigned plan (`wallet_holds`). Not a ledger row; moves no money. A plan has one hold at a time; after exhaustion a **refill hold** (sequence 2, 3...) can follow |
| **Hold amount** | Plan override, or plan data × the zone's highest price for that buyer at the moment the hold is placed (D72) |
| **Accrued** | Usage charged against a hold so far, including unposted and provisional parts (`consumed_amount`) |
| **Posted** | The part of the accrued amount already debited from the balance (`posted_amount`) |
| **Reserved** | Sum over active holds of `amount − posted` (`wallets.reserved_amount`) |
| **Available** | `balance − reserved`, stored as `wallets.available_amount` (D42) |
| **Outstanding** | Usage that couldn't be charged because nothing was available (`wallets.outstanding_amount`, D47) |
| **Waiting hold** | A hold the wallet couldn't cover yet; reserves nothing. Its plan is `awaiting_funds` (add plan, not at Yesim), blocked at Yesim (unfunded new eSIM), or blocked after exhaustion (refill) |
| **Usage charge** | One row per hold per UTC day (`usage_charges`), with **one line per network** (`usage_charge_lines`); posted once as one ledger row |
| **Estimated / final** | A usage charge is `accruing` (provisional, zone-max price; shown as **estimated**, D82) until its day is re-priced per network, or finalised at the zone maximum after `usage_rating_finalise_days` (D83). Then it's `rated` (final), then `posted` |
| **Unpriced usage** | Bytes used on a network with no Yesim data price. Never charged 0; under admin review (D75) |
| **Wallet top-up** | Money into a wallet (approved request or admin credit). Never a plan |

Invariants (DB CHECKs plus the nightly `billingVerify` job):
- `available_amount = balance − reserved_amount`, `available_amount ≥ 0`, `reserved_amount ≥ 0`,
  `outstanding_amount ≥ 0`. So `balance ≥ 0` on every wallet.
- `balance = Σ ledger.amount`; `reserved_amount = Σ (amount − posted)` over active holds;
  `outstanding_amount = Σ uncollected − Σ recovered`.
- Per hold: `0 ≤ posted ≤ consumed`. Per usage charge: `amount = Σ priced line amounts`.
- At most one usage charge per (hold, UTC day), one ledger row per usage charge (unique keys).

## 3. Pricing (D76–D80)

### 3.1 Inputs

| Input | Where | Who sets it |
|---|---|---|
| **Yesim €/MB per network** | `price_list_rates` (current price list version), keyed by network (TADIG). Blank = no data price | Yesim, synced from the API (§12, D85) |
| **Reseller markup %** | `reseller_profiles.markup_percent`. New resellers get the tenant setting `default_reseller_markup_percent` | **Admin only**; audit-logged; applies from the moment it's saved (D76) |
| **Discount %** | `discounts`: per reseller, optionally per plan; the most specific wins (D77) | Admin |
| **Retail markup %** | tenant setting `retail_markup_percent`, for direct sales (D79) | Admin |

### 3.2 Formula

```
reseller price per MB (network) = yesim_cost_per_mb(network)
                                × (1 + reseller.markup_percent / 100)
                                × (1 − discount_percent / 100)        discount: reseller+plan > reseller > none
house wallet price per MB       = yesim_cost_per_mb(network)          (we pay Yesim cost, D24)
direct retail price per MB      = yesim_cost_per_mb(network) × (1 + retail_markup_percent / 100)   (D79)
```

- **Rating happens at charge time.** Every usage line is priced with the price list, markup and discount in
  force when it's rated, and records all of them (§18.1). So a markup or discount change applies to usage
  rated after it's saved (D76).
- **Existing holds aren't resized** when prices change. If charges then reach the hold, the hold-exhaustion
  rule (§8.4) handles it.
- `PricingService` is the only code that applies this formula. Rounding: per-MB prices to 6 decimals,
  amounts to 4 (shown to 2).
- The **retail price** is what the admin sees when making a direct sale: the suggested `retail_amount` on
  the order (D52), which the admin can change. The house wallet itself is still charged at cost.

### 3.3 Plan prices shown to each viewer (D80)

For a plan and a viewer (a reseller, their assistants, or an admin looking at one reseller or at retail):
- **Per-MB range:** min and max of the viewer's price over the zone's **priced** networks, plus the **typical
  price = median** of those network prices.
- **Plan totals:** plan data × min, × median, × max.
- **Hold amount:** plan override, or plan data × max.
- Resellers and assistants see only **their own** prices. They never see Yesim's cost, any markup % (their
  own included, since it would reveal the cost), or other resellers' prices.

### 3.4 Admin plan form (D74)

- Shows the **calculated hold**:
  - at the default reseller markup;
  - the range across current resellers' markups and discounts;
  - the override, if set.
- Shows the network price table for the zone: Yesim cost per network, unpriced networks marked as blocked.
- **Warns** when the zone mixes very different prices: max/min Yesim cost over the zone's priced networks
  is greater than the tenant setting `zone_price_spread_warning_ratio` (default `3.0`, D84).
  The warning suggests a hold override or a narrower zone. It's a **warning only**, never a block: even
  single-country zones can exceed it (Italy is about 6× in the reference price list).

## 4. Zones and unpriced networks (D75)

- A network with a **blank data price** in the current price list is **blocked**: it may not be in any zone
  used by our plans.
- **Creating or editing a zone or plan:**
  - the admin form lists the zone's networks, with the unpriced ones marked;
  - the backend keeps them out: a new zone is created at Yesim with `createLocationZone` using **only the
    priced networks' TADIGs**, and stored with `created_by_us = true`.
  - Yesim's own checks (unknown TADIG `10001`, an identical zone already existing `10002`, too-expensive
    networks) are mapped to clear errors. On `10002` the existing zone is offered for reuse.
- A plan can be activated only if every network in its zone has a price (409 `ZONE_HAS_UNPRICED_NETWORKS`,
  listing them).
- **After a new price list is applied**, any zone of an **active** plan that now contains unpriced networks
  is reported:
  - admin alert `zone_unpriced_networks`;
  - **new sales of those plans are blocked** (409 `ZONE_HAS_UNPRICED_NETWORKS`) until the admin moves them to
    a clean zone. Agreed reading A-ZONE (D81): existing assigned plans keep working, and any usage on those networks is
    handled as below.
- **Usage on a network with no price** (should never happen; possible after a price-list change, or if Yesim
  routes outside the zone):
  - the line gets status `unpriced` and **no amount**. It is **never charged 0**;
  - for the hold's accounting it still counts at the zone's highest price, so a hold can't be overrun
    silently;
  - admin alert `unpriced_network_usage`, and the line appears in the review list
    (`GET /usage/unpriced`);
  - an admin either **sets a price** for it (`resolved`: charged as an extra `usage_charge` ledger row
    referencing the line) or **waives** it (`waived`), always with a note, audit-logged.

## 5. Lifecycle

```
                                  order (new eSIM or add plan)
                                              │
              conditional reserve succeeds ───┴─── it doesn't (not enough available)
                        │                                       │
                  hold ACTIVE                          hold WAITING
              Yesim: assign (any                  ┌────────────┴────────────┐
              activation option)              add plan                  new eSIM
                        │                  order AWAITING_FUNDS      only "first use"; assign, then BLOCK
                        │                         └─── funding queue (§7): oldest first, skip ahead ───┘
                        │                                 hold ACTIVE -> assign now / UNBLOCK
                        ▼
   metered every ~15 min (provisional, zone max) -> re-rated per network daily -> posted (§8, §9)
                        │
   charged cost reaches the hold -> hold EXHAUSTED, plan BLOCKED, refill hold WAITING (§8.4)
                        │                 └── funded -> refill ACTIVE, plan UNBLOCKED
   plan ends -> hold ENDING -> that day rated -> post the rest, release the remainder -> SETTLED (§11)

Sale failed -> hold RELEASED / CANCELLED. Unclear -> untouched until reconcile (§13).
Waiting longer than WAITING_PLAN_CANCEL_DAYS (30) -> CANCELLED automatically (§10).
```

`wallet_holds.status`: `waiting`, `active`, `exhausted`, `ending`, `settled`, `released`, `cancelled`.

## 6. Assigning a plan

`POST /orders/esim` (new eSIM) and `POST /esims/:id/plans` (add plan), both `@Idempotent()`. Extends
architecture.md §6.3.

**1. Pre-checks (no side effects).**
- The plan is active, and its zone has no unpriced network (D75).
- The write switch is on (D9). The eSIM is in scope and not END_OF_LIFE (add plan).
- **No outstanding amount** on the wallet: otherwise 409 `OUTSTANDING_BALANCE` (D47, D63).
- The activation option is valid (§6.1).
- **Hold amount** = `plan.hold_amount_override` if set, otherwise
  `ceil_to_cent(plan.dataBytes / 1,048,576 × max over the zone's networks of the buyer's price per MB)`
  (D72, D45). The basis price and `sized_by` are stored on the hold.

Failing any pre-check releases the idempotency key (A19).

**2. Transaction.** Single conditional updates (D42); order: sale cap -> daily counter -> wallet -> pool row.
1. **New eSIM only:** sale cap +1 if below the cap, else 503 `SALE_CAP_REACHED`.
2. **Daily counter** +1 if Yesim is called now, else 429.
3. **Reserve:** `wallet.updateMany({ where: { id, availableAmount: { gte: amount } }, data: { available −amount, reserved +amount } })`.
   - Count 1: hold `active` (sequence 1).
   - Count 0: hold `waiting`:
     - **add plan:** order `awaiting_funds`, stop (202, nothing to Yesim, D46);
     - **new eSIM:** `first_use` only, else 409 `ACTIVATION_REQUIRES_FUNDS`.
4. Pool reservation (pool mode, A34); insert the order `pending`; audit.

**3. Yesim** `affectPackageToSubscriber`, outside the transaction. **4. Outcome:** success -> `completed`
(and block if waiting); definite failure -> `failed`, hold released or cancelled, cap −1; unknown ->
`needs_check`.

- **Y12:** Yesim can't assign a plan already blocked, so an unfunded new eSIM is assigned, then blocked at once
  (gap accepted).
- **Y13:** blocked or unused plans cost nothing (D67).

### 6.1 Activation options (D27, D46)

| Option | Yesim | Funded | Unfunded add plan | Unfunded new eSIM |
|---|---|---|---|---|
| Activate now | `validityPeriod: periodDays` | ✓ | ✓ (sent when funded) | ✗ 409 |
| First use | no period | ✓ | ✓ | ✓ (only option) |
| Set date | `activePeriod: { start, end }` | ✓ | ✓ (sent when funded; start = now if already passed, D63) | ✗ 409 |

The default is `first_use`. "Set date" may be at most 365 days ahead.

## 7. Funding queue

- **When it runs:**
  - in the same transaction as every credit (top-up approval, admin credit);
  - after every hold release or settlement;
  - from the `fundingQueue` job every 5 minutes.
- **Order:** the wallet's `waiting` holds, by `queued_at, id`, **oldest first, skipping ahead** to the next
  that fits; a skipped one keeps its place (D50, default awaiting BA). `needs_check` orders are skipped until
  resolved.
- **Refill holds** (§8.4) are in the same queue.
- **Add-plan orders** also need the write switch on and the daily counter below its limit. If the daily
  limit holds a funded plan back, admins are alerted (`plan_held_by_daily_limit`, D63) and it goes out the
  next UTC day.
- **After commit:**
  - a funded add plan goes to Yesim (assign with its activation option);
  - a funded blocked plan (unfunded new eSIM, or a refill) is **unblocked** by `PackageStateEnforcer`.

  The desired package state is:

  ```
  active  =  the order has an ACTIVE hold with headroom (consumed < amount)
         AND NOT orders.admin_blocked
         AND NOT orders.rule_suspended
  ```

  The enforcer retries until Yesim matches; `package_state_drift` alert after 15 min.

## 8. Usage metering and rating

### 8.1 Metering every ~15 minutes (D25): provisional

`usageMeter`, `*/15 * * * *`, per tenant. It reads `listSubscriberPrepaidPackages` (V1, D97) for eSIMs with an
active, exhausted or waiting-blocked hold. A usage webhook also triggers an immediate meter.

```
delta_bytes = package.dataUsedBytes − hold.billed_bytes               (≤ 0 -> nothing to do)
provisional price = the zone's highest price per MB for the wallet owner, now (§3.2)
transaction (no wallet change):
  usage_charges upsert (hold, today): bytes += delta, status 'accruing'
    one provisional line (rate_basis 'zone_max'): amount += delta at the provisional price, cost likewise
  walletHold.updateMany({ where: { id, billedBytes: <previous> } }, billedBytes, consumedAmount += delta amount)
```

Provisional rating at the zone's highest price is conservative: the hold is consumed no slower than it
really is. Every API response and export that shows an `accruing` charge marks it **`estimated: true`**, for
resellers, assistants and admins alike (D82); the wallet and dashboard show estimated amounts separately from
final ones.

### 8.2 Daily re-pricing per network (D78, D83)

Yesim's `subscriberUsageOverPeriod` reports each day's usage **per country and per network** (MCC-MNC),
and `usageSync` stores it daily. Then `usageRating` (after `usageSync`) re-rates every `accruing` charge whose
day's report has arrived, **including earlier days whose report was late**:
1. **Split the metered bytes by network.** The day's metered bytes for the hold are split by each network's
   share of the eSIM's reported usage that day. The metered total stays authoritative; the report gives the
   split.
   - Several plans on one eSIM the same day are split by each hold's metered bytes.
   - Per-network quantities are mixed usage types, so the data share is taken from the day's type-33 share
     (D16).
2. **Price each network line** with §3.2 at that moment: `cost_per_mb`, markup, discount, `price_per_mb`,
   `amount`, `cost_amount`, price-list version.
   - Networks without a price become `unpriced` lines (§4).
   - Bytes the report can't attribute (e.g. Yesim reports less than we metered) stay a `zone_max` line.
3. Replace the provisional line(s). Adjust `hold.consumed_amount` by (rated − provisional): usually
   downwards, since provisional used the zone maximum. Status becomes `rated` (final).

**Late report (D83).** If Yesim's report for a day hasn't arrived:
- the day's charges **stay `accruing`** (estimated, not posted) and keep being checked by each `usageRating`
  run;
- after `usage_rating_alert_days` (tenant setting, default **2**) admins get `usage_rating_late` (once per
  day, listing the missing days);
- when the report arrives, the day is re-priced as above, however late;
- after `usage_rating_finalise_days` (tenant setting, default **7**) without a report, the day is **finalised
  at the zone's highest price**: the provisional lines stay (`rate_basis = zone_max`), the charge is marked
  `finalised_at_zone_max = true` and becomes `rated`, and admins get `usage_rating_finalised`.

### 8.2.1 Re-pricing a finalised day later (D83, assumption A-REPRICE)

When the report for a day finalised at the zone maximum arrives later, the day is listed for review
(`GET /usage/charges?finalisedAtZoneMax=true&reportAvailable=true`) and an admin re-prices it
(`POST /usage/charges/:id/reprice`, note required, audit-logged):
1. New per-network lines are computed as in §8.2, with the prices, markup and discount **recorded on the
   original lines** (the day is corrected, not re-rated at today's prices). The old lines are kept as
   `superseded`.
2. The difference d = new amount − finalised amount:
   - **not yet posted:** the charge simply takes the new amount;
   - **posted:** one `usage_reprice` ledger row (−d; usually a credit, since the zone maximum is the highest
     price). An increase is taken from `available` with one conditional update, anything not covered becomes
     outstanding (§9.2).
3. If the hold is still active, its `consumed_amount` moves by d (a decrease gives the plan headroom back).
4. `repriced_at` / `repriced_by_user_id` are set on the charge.

### 8.3 Usage on a waiting (blocked) plan

This shouldn't happen. If it does, the usage is accrued anyway, a critical alert `unfunded_usage` is raised,
and the enforcer retries the block. It's posted like overshoot (§9.2).

### 8.4 Hold exhaustion (D73)

After every meter or rating step, if `consumed_amount ≥ amount` on an active hold:
1. The hold becomes **`exhausted`**. The desired package state becomes blocked, so the enforcer **blocks the
   plan** (`modifySubscriberPrepaidPackageStatus active=false`).
2. A **refill hold** for the same order is created as `waiting` (sequence + 1; same amount rule as §6; joins
   the queue at the back).
3. When the funding queue funds it, the refill is `active`, the plan has headroom again, and the enforcer
   **unblocks it**.
4. Usage metered between exhaustion and the block (or rated higher later) sits **above the exhausted hold**.
   It's charged at posting from `available`, and anything not covered becomes **outstanding** (D47, §9.2).
   New usage after a refill is charged against the refill.
5. Admin alert `plan_hold_exhausted` (informational).

The plan's data limit at Yesim still applies. With the default hold (data × the zone's highest price),
exhaustion can only happen after a price or markup change, or with a smaller override.

## 9. Daily posting

`usagePosting`, after `usageRating` each day, per tenant. Only **`rated`** (final) charges are posted, never
estimated ones, so a late day is posted when it's re-priced or finalised (D83).

### 9.1 Within the hold

The part `x` of the charge covered by its hold (up to `amount − posted`), in one transaction:
- ledger `usage_charge` (−x), referencing the usage charge;
- `wallet.updateMany({ reservedAmount >= x }, balance −x, reserved −x)`;
- hold `posted += x`;
- charge -> `posted`.

### 9.2 Above the hold: overshoot (D47)

The rest `y` comes out of `available` with one conditional update. Whatever isn't covered goes to
`uncollected_amount` and `wallets.outstanding_amount`, with an `outstanding_balance` alert. While
outstanding > 0, **new plan orders are refused** (D63). The next credit pays it first (§14).

Unpriced lines are never posted until resolved (§4).

## 10. Automatic cancellation of unfunded plans (default, awaiting BA: D53)

`waitingPlanExpiry`, daily. Holds `waiting` for longer than `WAITING_PLAN_CANCEL_DAYS` (default 30):
- **Add plan:** cancelled (nothing at Yesim).
- **Blocked new eSIM, never used:** `deleteSubscriberPackage`, then cancelled.
- **Refill hold** of an exhausted plan: the refill is cancelled and the plan **ends** (§11). If its package
  was never used, it's deleted at Yesim.

Admins are notified each time. Owners and admins can cancel a waiting plan earlier.

## 11. Plan end and release

A plan ends when metering, `packageSync`, a webhook, or an admin delete/clean/END_OF_LIFE sees its package
`expired`, `depleted` or `deleted`. Then:
1. Final meter. The plan's current hold becomes **`ending`**.
2. After its last days are **final** (re-priced or finalised, §8.2; up to `usage_rating_finalise_days` if a
   report is late), post its remaining charges (§9).
3. **Release** the rest: `r = amount − posted`, one conditional update; hold `settled`. A waiting refill of
   the same order is cancelled.
4. `fundWaiting(wallet)`.

## 12. Price list sync (D33, D75, D78, D85; assumption A-PSYNC)

Yesim maintains the prices; we **sync them from the API**. There's no file upload.
1. **`priceListSync`** (daily after `catalogSync`, and `POST /price-lists/sync` for admins):
   - `listResellerTariff {resellerId}` -> our tariff (`roamingplanid`);
   - `listTariffRule <roamingplanid>` -> one rule per network: `datarate` (€/MB), currency, `active`, TADIGs,
     MCC-MNC, country. Voice/SMS rates are ignored.
2. Each rule is stored raw (`price_sync_rows`) and matched to a **network** (`operators`, by TADIG / network
   ID). A network that's missing, inactive or has no data rate is **blank**: it becomes blocked (D75).
3. Compared with the current version. **Unchanged:** the sync is recorded as `unchanged`, no new version.
   **Changed:** the next `price_list_versions` with `price_list_rates` is created **automatically** (Yesim's
   prices are what Yesim bills us) and admins get `price_list_changed` with the differences:
   - new / changed / removed network prices;
   - **networks with a blank data price** (they become blocked);
   - **active plans whose zone now contains blocked networks** (§4).
4. **No markup in the price list:** markup is per reseller (D76).
5. Resellers download their price list (`csv`/`xlsx`/`pdf`): per network and per plan, **their own** prices
   (§3.3). Never Yesim's cost.

The layout of Yesim's price list is the one in `docs/reference/PriceList.csv` (Country, Country code, ISO2,
Operator, TADIGs, MCC-MNC, "Data, €/MB", voice/SMS columns ignored, 4G/5G/VoLTE flags). That file is a
**reference and test fixture** (D85): tests build fake `listTariffRule` answers from it, and the reseller
download uses the same column order.

A new price list applies to usage rated after it's created (A-TIME, D81). Existing holds aren't resized (§3.2).

## 13. Failures and unclear outcomes (no refunds)

| Situation | Hold |
|---|---|
| Definite failure (D2, D8) | Released (active) or cancelled (waiting); sale cap −1 for new eSIM |
| Unknown outcome (`needs_check`) | Untouched; a waiting one keeps its place but isn't funded until resolved |
| Reconcile finds the package (D6, D7) | Order `completed`; if waiting (new eSIM), the enforcer blocks |
| Reconcile proves no package (after the fresh re-query, D7) | Released / cancelled |

## 14. Wallet top-ups, credits and adjustments

- **Top-up approval** (D26, D66), one transaction:
  1. claim the request (`pending` -> `approved`);
  2. ledger `topup` (+X);
  3. **outstanding recovered first** (ledger `outstanding_recovery`, D47);
  4. `fundWaiting(wallet)`;
  5. receipt (Phase 5).
- **House wallet:** admin `deposit` credits (D51, default awaiting BA).
- **Adjustments** (admin, description required):
  - negative ones use `updateMany({ availableAmount >= X })`, otherwise 409 `INSUFFICIENT_AVAILABLE`;
  - positive ones work like a credit.

## 15. House wallet and direct sales

- Same rules as reseller wallets. Its price per MB is **our Yesim cost** per network, so the house wallet
  tracks what Yesim charges us.
- **Direct customers pay outside the platform** (D52). The admin records `orders.retail_amount`; the form
  suggests the retail price: plan data × the zone's typical (median) retail price per MB, using the tenant's
  **retail markup** (D79).

## 16. Admin package changes (D3) and holds

| Action | Effect |
|---|---|
| Limits up (`addBytes`) | Extra hold = `addBytes` × the zone's highest price for the buyer (or the override pro rata), reserved **before** the Yesim call; 409 `INSUFFICIENT_FUNDS` otherwise; given back on a definite failure |
| Limits down | Hold amount lowered (never below `consumed`); difference released |
| Extend expiry | None |
| Block / unblock | `orders.admin_blocked`; the enforcer applies it |
| Delete package / clean / END_OF_LIFE | Plan ends (§11) |

## 17. Documents and reports

Statements **and invoices** are based on the **per-MB usage charges**, per plan per day (D88). Tax wording is
a **configurable tenant setting** (the accountant supplies the wording and rate).
- **Monthly statement** per wallet: per-plan daily usage charges (with the per-network lines), top-ups,
  outstanding recovered, adjustments and re-pricing corrections; holds as a memo. Only final charges are
  listed; estimated ones appear as a memo, labelled estimated.
- **Usage invoice** per wallet and period: the final per-plan daily usage charges.
- **Receipt** per wallet top-up (A17). **Credit note:** corrections only.
- Direct-customer invoices follow D52 (customers pay outside the platform; default awaiting BA).

## 18. Yesim cost tracking and reconciliation

Decision D64. v1, tenant 1, **admin only**, module `profit_reports` (D65). Tenant-level funding is v2 (D68).

### 18.1 What each usage charge records

Each usage charge has **one line per network** (`usage_charge_lines`). Every line records:

| Column | Meaning |
|---|---|
| `operator_id`, `country_iso2` | The network (null = not attributable) |
| `rate_basis` | `network`, or `zone_max` (provisional / not attributable / fallback) |
| `status` | `priced`, `unpriced` (D75), `resolved`, `waived`, `superseded` (replaced by a later re-pricing, §8.2.1) |
| `bytes` | Data on that network |
| `cost_per_mb` | **Yesim's per-MB cost to us** at rating time |
| `markup_percent`, `discount_percent` | The buyer's markup and discount at rating time |
| `price_per_mb` | **Our per-MB price to the buyer** (= cost × (1+markup) × (1−discount); house wallet = cost) |
| `amount`, `cost_amount` | Bytes at each price |
| `price_list_version_id` | Which price list was used |

Every report is a `GROUP BY` over these lines. No Yesim call is needed.

### 18.2 Reports

All take `from`, `to` and `granularity=day|month|year`, `profit_reports:view`:

| Report | Grouping | Source |
|---|---|---|
| **Yesim cost** | per period, `?by=esim|reseller|country|network` | `cost_amount` of the lines (exact per network and country now; estimated days marked) |
| **Profit** | per period, `?by=reseller|esim|network` | **profit = reseller charges − Yesim cost** on reseller-wallet lines |
| **House wallet (direct)** | per period | Yesim cost of house-wallet lines next to recorded `retail_amount` |
| **Unpriced usage** | list | lines `unpriced` / `resolved` / `waived` (§4) |
| **Reconciliation** | current + daily history | §18.3 |

### 18.3 Reconciliation: live Yesim balance vs what our records imply

```
implied balance = opening entry + Σ payments to Yesim + Σ corrections
                − Σ cost_amount of every usage line since the opening entry (estimated, rated, posted, unpriced at zone max)
difference      = live balance (getResellerInfo.balance, normalised from "8870,59") − implied balance
```

- `supplier_balance_entries` (admin-entered, audit-logged, never edited): one `opening` entry, then
  `payment`s and `correction`s.
- `supplier_balance_snapshots`: daily (`supplierBalanceSnapshot`) and whenever the reconciliation is viewed.
- The difference is flagged above `yesim_reconciliation_tolerance` (default `1.00`), with the alert
  `yesim_balance_mismatch`. Estimated days use the zone maximum, so today's implied balance is
  conservative.
- Shown on the finance pages and on the Yesim connection page for users with `profit_reports:view`.

## 19. Tables (tenant DB)

Definitions: [schema-tenant.md](schema-tenant.md).

| Table | Purpose |
|---|---|
| `wallets` | `balance`, `reserved_amount`, `available_amount`, `outstanding_amount` |
| `wallet_ledger` | `topup`, `usage_charge`, `usage_reprice`, `outstanding_recovery`, `adjustment`, `deposit` |
| `wallet_holds` | per order, `sequence` (refills); amount, `basis_price_per_mb`, `sized_by`, status, consumed / posted / released, billed bytes, `queued_at` |
| `usage_charges` | per hold per UTC day; totals; status `accruing` (estimated) / `rated` / `posted`; `finalised_at_zone_max`, `repriced_at`; `unpriced_bytes`; `uncollected_amount` |
| `usage_charge_lines` | per network: bytes, cost, markup, discount, price, amounts, status (D64, D75, D78) |
| `reseller_profiles.markup_percent` | per-reseller markup (D76) |
| `plans.hold_amount_override` | optional per-plan hold (D72) |
| `zones.created_by_us` | zones created via `createLocationZone` without unpriced networks (D75) |
| `price_syncs`, `price_sync_rows`, `price_list_versions`, `price_list_rates` | Yesim €/MB per network, synced from the API; null = blocked |
| `supplier_balance_entries`, `supplier_balance_snapshots` | Yesim balance reconciliation |
| `orders`, `sale_caps`, `sales_daily_counters` | as before |

## 20. Jobs

| Job | Schedule | Does |
|---|---|---|
| `usageMeter` | `*/15 * * * *` | §8.1 provisional metering, exhaustion check |
| `usageSync` | `20 0 * * *` | yesterday's per-country/per-network usage from Yesim (also reports) |
| `priceListSync` | `10 2 * * *` | §12 Yesim prices per network from the API; new version only when changed |
| `usageRating` | `0 1 * * *` | §8.2 re-price every estimated day whose report has arrived; exhaustion check; late alert after 2 days, finalise at the zone maximum after 7 (D83) |
| `usagePosting` | `30 1 * * *` | §9 post `rated` (final) charges |
| `fundingQueue` | `*/5 * * * *` | §7 + enforcer retries + funded add plans sent to Yesim |
| `waitingPlanExpiry` | `0 2 * * *` | §10 |
| `supplierBalanceSnapshot` | `0 6 * * *` | §18.3 |
| `billingVerify` | `15 3 * * *` | recompute balance, reserved, available, outstanding, sale cap; alert on differences |
