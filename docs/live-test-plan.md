# Live test plan: Yesim live test account

Manual plan for testing the backend against the **Yesim live test account** (decisions D17–D20, confirmed by
D35, in [decisions.md](decisions.md); billing per D24–D27, [billing.md](billing.md)). Automated tests never touch this account. Everything here is run by a
person, on purpose, and recorded.

## Why this needs a plan

- The account is a **real** Yesim account with **25 real eSIMs** on real networks.
- Every new sale **permanently consumes one eSIM**. An assigned eSIM never returns to Free.
- Packages may **cost real money** (not yet confirmed).
- So:
  - read-only checks come first;
  - every sold eSIM is reused as much as possible (add plan, eSIM actions, blocked/unblocked plans, usage
    metering, sync and webhooks all run on eSIMs already sold);
  - every sale uses the **smallest, cheapest plan** available;
  - each eSIM has a named purpose before it's spent.

## eSIM budget (25)

| IDs | Count | Purpose | Stage |
|---|---|---|---|
| E1–E4 | 4 | Normal account-mode sale flow (direct, reseller, assistant, discount) | 3, 5 |
| E5 | 1 | Y1: `affectPackageToSubscriber` with the subscriberId of a Free eSIM (pool mode) | 6 |
| E6 | 1 | Timeout test: very short client timeout, then check whether the sale completed | 7 |
| E7–E10 | 4 | End-to-end installs on real phones: usage, webhooks, ES2+ statuses | 8 |
| E11–E15 | 5 | Kept for frontend sell-flow testing later | 9 |
| E16–E25 | 10 | Reserve. Untouchable without supervisor approval | none |

`YESIM_MAX_TOTAL_SALES=15` equals E1–E15. The reserve is **beyond the cap**. Using it means consciously
raising the cap, which is recorded in the eSIM register with the reason.

Possible saving: E1–E4 can be installed on phones in Stage 8 instead of selling E7–E10. An assigned eSIM
can still be downloaded once, as long as nobody installed it before. If we do that, E7–E10 go back to the
reserve.

## Guard settings for every session

- **On the office network** (D100). Yesim whitelists our office's IP; from anywhere else every call fails with a
  connection error or Yesim error 9 (`SRC_IP_NOT_AUTHORISED`). Automated tests never call Yesim.
- **Credentials only in the local `.env`** (D91): token, account ID and reseller ID are never committed and
  never written into this plan, the eSIM register, logs or test fixtures. `.env.example` lists the setting
  names with placeholders.

```
YESIM_ACCOUNT_LABEL=live-test
YESIM_ALLOW_WRITES=false        # true only for the duration of a stage that needs writes, then back to false
YESIM_DAILY_SALE_LIMIT=3        # counts new eSIMs AND add plan, per UTC day
YESIM_MAX_TOTAL_SALES=15
```

Since D22/D44 the account settings live in tenant 1's `tenant_supplier_connections` row, with the token
encrypted (written once with `npm run tenant:supplier -- --tenant 1 --from-env`). There, keep `accountLabel=live-test`,
`saleEsimSelection=account` (pool only during Stage 6) and `allowWrites=false` except during a stage that
needs writes. **Writes need both** the env switch and the row flag.

The daily limit of 3 includes add-plan orders, so the stages are spread over several UTC days (schedule
below).

**Stop rules.** Stop immediately, set `YESIM_ALLOW_WRITES=false`, and record what happened if any of these
occur:
- an eSIM is consumed that wasn't planned;
- one order produces two eSIMs;
- Free/Affected counts don't match the register;
- an unexplained charge appears on the Yesim balance.

Don't continue until it's understood.

## eSIM register (fill in as you go)

Keep this table up to date. It's the source of truth for what has been spent.

| ID | Date (UTC) | Order ID | ICCID (last 6) | subscriberId | Plan / template | Sold how | Yesim balance before → after | Installed on | Notes |
|---|---|---|---|---|---|---|---|---|---|
| E1 | | | | | | | | | |

Also record after every session: Free/Affected from `esimStatusPerAccount`, the sale-cap counter from
`GET /yesim/connection`, and the Yesim balance.

## Schedule

| UTC day | Stage(s) | Sale attempts (limit 3) |
|---|---|---|
| Day 0 | 0, 1, 2 (no eSIMs) | 2 (the Stage 2 failure drills; holds released, no eSIM consumed) |
| Day 1 | 3 (E1) + 4.1 (add plan on E1) | 2 |
| Day 1b | 4.8–4.10 (unfunded add plan, activation options on E1) | 3 |
| Day 2 | 5 (E2, E3, E4) | 3 |
| Day 3 | 6 (E5) + 7 (E6) | 2 + retries if needed |
| Day 4+ | 8 (E7–E10, phones; two per day plus add plan) | ≤ 3 per day |
| later | 9 (E11–E15, frontend) | ≤ 3 per day |

---

## Stage 0: prerequisites (no Yesim calls)

1. `YESIM_URL` and `YESIM_TOKEN` received and written **only** to the local `.env` (D91); everything else is
   discovered (D98). We're on the office network; Yesim whitelists its IP (D100).
2. `.env` set with the guard settings above. `YESIM_ALLOW_WRITES=false` (D92).
3. **Webhook testing (Phase 5, D92):** development runs locally (D89), so Yesim's webhooks need a **tunnel**
   giving the local backend a public HTTPS URL. Webhook URLs are configured in the Yesim web interface,
   pointing at the tunnel with the secret. Not needed before webhook testing starts.
4. Two or more test phones (one iOS, one Android if possible) that support eSIM, **located in a country
   covered by the test plan's zone**. Without coverage, Stage 8 can't produce usage.
5. Agree who runs the sessions and who signs off on any change to the cap or the reserve.

## Stage 1: read-only (0 eSIMs, `YESIM_ALLOW_WRITES=false`). Available now.

| # | Step | Expect | Answers |
|---|---|---|---|
| 1.0 | Be on the office network | | |
| 1.1 | `npm run yesim:smoke` (**the first call ever made** to the test account, D92); then `npm run tenant:supplier -- --tenant 1 --from-env` (stores the connection, prints the webhook URLs once) | 6/6 steps OK; reseller, account, sponsor and network profile discovered. A connection error or error 9 prints "check you're on the office network". Account found. **Free = 25, Affected = 0**. Smallest templates listed. **Record the Yesim balance**: it becomes the reconciliation `opening` entry (D64) | Y2 (paths), Y3 |
| 1.2 | Note the per-command latency from 1.1 | Baseline for Stage 7 | |
| 1.3 | Inspect `listSubscriber {accountId}` (smoke `--json`): 25 subscribers, `sim.status` FREE | Proves listing by account works without prefix fields | part of Y5 |
| 1.4 | *Phase 2+:* `GET /yesim/connection` | Label `live-test`, writes disabled, cap 0/15, today 0/3, live balance shown | |
| 1.5 | *Phase 2+:* run `catalogSync` | Zones, countries, operators filled. Templates appear as `draft` plans | |
| 1.6 | *Phase 2+:* coverage endpoints for the testers' country | The country, its operators, and a zone that contains it | Stage 0.4 |
| 1.7 | *Phase 3+:* `inventorySync` | Snapshot Free 25 / Affected 0 | |
| 1.7b | *Phase 2+:* run `priceListSync` and compare a sample of networks with `docs/reference/PriceList.csv` | Same €/MB per network; blank networks match; a second run reports `unchanged` | Y18 |
| 1.8 | Read-only probe of `listSubscriber` with `iccidPrefix` and then `iccid` (13+ digits of a known ICCID) | One of the two styles works | Y5 field names |

## Stage 2: writes that consume no eSIM (0 eSIMs)

Set `YESIM_ALLOW_WRITES=true` for this stage only.

| # | Step | Expect |
|---|---|---|
| 2.1 | *Phase 2:* `POST /plans` creating the **smallest possible test plan**: single country covering the testers, e.g. 100 MB / 1 day. Make sure every network in its zone has a price in the current price list (import Yesim's list first), give the test reseller a markup, then set it `active`. Check the pricing preview shows the hold and per-network prices | `createPrepaidPackageTemplate` OK. Plan row with the Yesim template ID. Audit row |
| 2.2 | *Phase 2:* `PATCH /plans/:id` renaming it | `modifyPPTCore` OK. Name synced |
| 2.3 | *Phase 3:* **definite-failure drill**. Point `YESIM_URL` at an unroutable address (e.g. `https://10.255.255.1`), then make one sale | `UND_ERR_CONNECT_TIMEOUT` -> order `failed`, **hold released**, no ledger row, **cap unchanged**, nothing reached Yesim |
| 2.4 | *Phase 3:* **unknown-outcome drill**. Point `YESIM_URL` at a local server that accepts the connection and never answers, then make one sale | Overall timeout -> 202 `needs_check`, cap +1, **hold still reserved** |
| 2.5 | Restore the real `YESIM_URL`. Run `reconcileOrders` | Account-mode auto-match finds **zero** candidates -> stays `needs_check`, alert "needs admin" |
| 2.6 | `POST /orders/:id/resolve {outcome:'failed', note}` | Order `failed`, **hold released** (reserved back to 0), no ledger row, **cap back down**, audit row |
| 2.7 | `esimStatusPerAccount` | Still Free 25. Proves 2.3–2.6 consumed nothing |

These drills test the hold-release, `needs_check`, reconcile and manual-resolve paths for free. Two sale attempts
count toward that day's limit.

Set `YESIM_ALLOW_WRITES=false` at the end.

## Stage 3: first real sale (E1, account mode)

`YESIM_ALLOW_WRITES=true`. Direct sale by admin, smallest plan.

| # | Step | Expect |
|---|---|---|
| 3.1 | Record Yesim balance (smoke) and Free/Affected | Free 25 |
| 3.2 | Admin deposits enough into the house wallet for one hold, then `POST /orders/esim` (activation `first_use`) with a fresh `Idempotency-Key` | 201: ICCID, activation code, SM-DP+ address, LPA, QR, `funding: 'active'`. Order `completed`. `esims` + `esim_packages` rows. House wallet: **hold** for the plan's maximum cost at Yesim cost per MB; balance unchanged, reserved = hold, no ledger row. Cap 1/15, today 1/3 |
| 3.3 | Replay 3.2 with the **same key and body** | Same order, same status. **No new Yesim call** (check `yesim_api_logs`) |
| 3.4 | Same key, different body | **422** `IDEMPOTENCY_KEY_REUSED`. No Yesim call |
| 3.5 | Yesim balance again; Free/Affected | Free 24 / Affected 1. Per Y13 (D67) an unused plan costs nothing, so the balance should **not** change until data is used. A change here is a stop-rule event |
| 3.6 | `GET /esims/:id?refresh=true`, `GET /esims/:id/provider-status`, `GET /esims/:id/credentials` | Mirror matches Yesim. Install status `not_installed`. Install details shown; **PIN/PUK shown** by `/credentials` (D28) and that read is audited. Check that PIN/PUK and the activation code appear in **no** log, `yesim_api_logs` row or audit JSON. (Answers Y16) |
| 3.7 | `GET /esims/:id/qr` | Scannable QR (scan with a phone camera to read the LPA text only; **don't install**, so E1 stays installable for Stage 8) |
| 3.8 | `packageSync` | Package: limit = plan bytes, used 0, `pending_activation` (or active) |

## Stage 4: reuse E1. No new eSIMs.

| # | Step | Expect | Attempts |
|---|---|---|---|
| 4.1 | **Add plan** on E1 (`POST /esims/:id/plans`), smallest plan, `first_use`, house wallet funded | New package on the same subscriber, `funding: 'active'`, second hold. Cap unchanged. Today 2/3 | 1 |
| 4.2 | Suspend, then reactivate (`modifySubscriberStatus`) | Statuses mirrored. Audit rows | 0 |
| 4.3 | Extend a package (admin, `reason`) | Expiry changed in Yesim. Reason in audit | 0 |
| 4.4 | Change limits: add 10 MB (admin, `reason`) | New total limit in Yesim, other fields untouched | 0 |
| 4.5 | Block, then unblock a package | `active` false -> true | 0 |
| 4.6 | Try 4.3–4.5 as a reseller/assistant on an eSIM they own | **403** | 0 |
| 4.7 | `packageSync` again | All changes reflected | 0 |
| 4.8 | *Next UTC day.* Make the house wallet's available balance smaller than one hold (just don't deposit more). **Add plan** on E1 | 202 `awaiting_funds`. **No Yesim call at all** (`yesim_api_logs` empty for it, D46); no package on E1; hold `waiting`; no daily attempt used yet | 0 |
| 4.9 | Admin deposit covering the waiting hold | Same transaction: hold `active`. The funding queue then sends `affectPackageToSubscriber` (now counts as a daily attempt); the package appears active. If two plans wait, the oldest is funded first, skipping ahead only when it doesn't fit (D50) | 1 |
| 4.10 | Add plan with `activation: {mode:'date', start: tomorrow}`, then one with `mode:'now'` | `activePeriod` / `validityPeriod` sent as designed; package dates in `packageSync` match (D27) | 2 |
| 4.11 | As admin: `PATCH /esims/:id/status` E1 -> SUSPENDED, then ACTIVE. Do **not** test END_OF_LIFE here (it's final) | Statuses mirrored. A reseller can't reactivate an admin suspension (D57) | 0 |

## Stage 5: reseller channel (E2–E4)

Set up beforehand, no Yesim cost: reseller A (wallet topped up via an approved **wallet top-up** request),
reseller B, and an assistant of A with `sell_esim:manage` (and a discount for A, D49).

| # | Step | Expect |
|---|---|---|
| 5.1 | E2: reseller A sells | **Hold** on A's wallet at A's per-MB price; no debit. `reseller_id` = A |
| 5.2 | E3: A's assistant sells, through a reseller plan | Hold as 5.1. `created_by` = assistant. A's assistant can see PIN/PUK of E3 with `esims:view`; the view is audit-logged (D56) |
| 5.3 | E4: **reseller B with zero balance** sells to a customer record, activation `now` first, then `first_use` | `now` -> 409 `ACTIVATION_REQUIRES_FUNDS`, nothing sent to Yesim. `first_use` -> 201 `funding: 'waiting'`: eSIM assigned and the plan **blocked at once** (measure the gap in `yesim_api_logs`; Y12). Then approve a wallet top-up for B: unblocked automatically. `customer_id` set |
| 5.4 | Reseller B lists/gets E2–E3, tries to suspend E2 | Empty list / **404** (isolation on real data) |
| 5.5 | A 4th sale attempt the same day | **429** daily limit (3/3), nothing debited |
| 5.6 | Free/Affected | Free 21 / Affected 4 (plus any add-plan packages, which don't change counts) |

## Stage 6: Y1, selling to a Free subscriberId (E5)

`SALE_ESIM_SELECTION=pool` for this stage only.

| # | Step | Expect |
|---|---|---|
| 6.1 | Run `poolSync` | 21 rows `available`, matching Free in Yesim |
| 6.2 | One sale | **Y1 = yes:** 201, and the sold ICCID **is the reserved pool row**. Pool row `sold`. **Y1 = no:** a Yesim error code. Record it exactly |
| 6.3 | If Y1 = no | Definite failure -> hold released. The pool row may be `quarantined`. Check `getSingleSubscriber` says FREE, then release it (`POST /inventory/pool/:id/release`). **No eSIM consumed**, so E5 goes back to the budget |
| 6.4 | Switch back to `SALE_ESIM_SELECTION=account` | Record the Y1 result in open-questions and the decision log |

## Stage 7: timeout test (E6)

Goal: Yesim **receives** the sale, but our client gives up before the answer arrives.

| # | Step | Expect |
|---|---|---|
| 7.1 | From `yesim_api_logs`, take the shortest `affectPackageToSubscriber` duration (Stages 3–6) and the read latency (1.2) | e.g. sale 900 ms, read 150 ms |
| 7.2 | Set `YESIM_TIMEOUT_MS` between the two, about halfway (e.g. 500 ms). Keep `YESIM_CONNECT_TIMEOUT_MS` normal | The request is sent but the answer is missed |
| 7.3 | One sale | 202 `needs_check`. Cap +1 |
| 7.4 | Wait `RECONCILE_MIN_AGE_MIN`, run `reconcileOrders` | **If Yesim completed it:** auto-match finds exactly one candidate -> order `completed`, `resolution='auto_match'`, eSIM row created |
| 7.5 | **If Yesim did not complete it** (timeout too short) | Zero candidates -> manual. Confirm in the Yesim web UI that nothing was assigned, then resolve `failed` (hold released, cap −1). Raise the timeout and retry. Retries consume no eSIM |
| 7.6 | Restore `YESIM_TIMEOUT_MS=30000` | |

## Stage 8: real phones (E7–E10, or E1–E4 if reused)

Needs Phase 4 (webhooks, usageSync, packageSync) and the **tunnel** from Stage 0.3 (webhook testing, noted
for Phase 5). Configure the usage and ES2+ webhook URLs in the Yesim web interface, pointing at the tunnel's
public URL with the secret. Set usage thresholds low (e.g. 50 % and 80 %)
so the small plan crosses them quickly.

| # | Step | Expect | Answers |
|---|---|---|---|
| 8.1 | Install an eSIM on phone 1 (iOS) by QR, phone 2 (Android) by QR or manual activation code | ES2+ webhooks arrive. Raw payloads stored. `install_status` moves along. **Record every status value seen** | Y7 |
| 8.2 | Replay one stored webhook payload to our endpoint | Answer `{"result":{"code":0,"msg":"OK"}}`, no second processing (dedupe) | |
| 8.3 | Use data until 50 % / 80 % | Usage webhooks (each triggers an immediate meter). Package `data_used_bytes` updated. Usage alert created once per threshold | |
| 8.4 | Watch `usageMeter` (every 15 min) during use | `usage_charges` for today grows with bytes × the zone's highest per-MB price, shown as **estimated** to the reseller and the admin; hold `consumed_amount` grows; **wallet balance doesn't change yet**; available unchanged | D25, D82 |
| 8.5 | Compare metered bytes with the phone's counter and with Yesim's own figures | Close (Yesim counts network-side) | Y14 |
| 8.6 | Next UTC day: `usageSync`, `usageRating`, then `usagePosting` for yesterday | Yesterday's charges re-priced per network and no longer estimated (D83); if the per-network report is late they stay estimated. **Record when the report arrives each day** and whether later reads change it. One `usage_charge` ledger row per plan for yesterday; balance and reserved both drop by it. `usage_daily` rows with bytes and `supplier_cost`; compare with `cost_amount`. Check whether `quantityPerCountry` is split by type | Y8, Y10, Y17 |
| 8.7 | Use up the package fully | Data stops. State `depleted`. Hold **settled**: last usage posted, remainder released; available goes up by the remainder. `billingVerify` reports no difference | D24 |
| 8.8 | Add a plan to the depleted eSIM | Data resumes on the phone (no reinstall). Counts toward the daily limit | |
| 8.9 | Suspend while browsing, then reactivate | Data stops, then resumes. Confirms the INACTIVE/SUSPENDED choice | Y6 |
| 8.10 | An unfunded **new eSIM** (blocked, first use) installed on a phone: try to use data, then fund it | No data while blocked (no `unfunded_usage` alert); data starts after the automatic unblock | B4, Y13 |
| 8.11 | Let a 1-day package expire | State `expired`; hold settled and the remainder released. Dashboard status breakdown correct | |
| 8.12 | Dashboard, usage export **CSV and PDF**, revenue report over the test days | Numbers match `usage_daily`, `usage_charges` and the register | D31 |
| 8.13 | Delete the eSIM on a phone | ES2+ status for deletion recorded | Y7 |
| 8.14 | `/reports/yesim-reconciliation` after the usage days (opening entry from 1.1, any payments recorded) | Live Yesim balance vs implied balance: difference within the tolerance, or explained (unmetered last interval, Yesim rounding). `/reports/yesim-cost` by eSIM matches the register | D64 |

## Stage 9: frontend sell flow (E11–E15)

Reserved for when the frontend exists. Same guards. One eSIM per frontend scenario (direct sale, reseller
sale, assistant sale, add-plan path, blocked-plan path, QR/email display), up to 5.

## Optional, end of campaign, approval needed

Only on an eSIM that has finished all its reuse tests:
- `DELETE` a package and `clean-packages` (removes plans, costs no eSIM);
- `end-of-life` (**makes that eSIM permanently unusable**).

These are covered by automated tests with a mocked client. Run them live only if the supervisor wants proof
on real data.

## Not covered by this plan (pending: item 5 of the request)

The request's item 5 was cut off ("Not testable with 25 eSIMs, so they move back to the open…"). Proposed
list, to be confirmed:
- `listSubscriber` paging / response size for accounts with thousands of eSIMs (Y5 paging).
- Account-mode auto-match **ambiguity** with several simultaneous `needs_check` sales (A2).
- The account running **out of Free eSIMs** (Yesim's error and our mapping), which would need all 25.
- Pool mode under concurrent sales (`SKIP LOCKED`) and `poolSync` at scale.
- `usageSync` / `packageSync` duration at production volume.
- Daily limit behaviour at production volume (200).

All of these get automated tests with the mocked client instead.
