# Open questions

What's **still undecided** on 2026-10-29 (after the answers recorded as D37–D95). Approved design choices
A41–A53 now live in [decisions.md](decisions.md). Decisions already taken are in [decisions.md](decisions.md). When a
question is answered, add a decision there, remove the question here, and update the affected docs. 

Each item has the **assumption** the docs use until it's answered. Code built on an assumption keeps it in
one place, so changing it later is cheap.

## 1. For the supervisor

| # | Question | Assumption used until answered | Blocks |
|---|---|---|---|

## 2. Billing still open

Pricing is decided (D72–D85): Yesim €/MB **per network**, synced from Yesim's API (D85), per-reseller markup
and discount.

**Defaults awaiting the BA** (approved by the supervisor as working defaults, D63). These are in force, each in one place so it's cheap to
change: D50 (B6 skip-ahead funding), D51 (B10 house-wallet credits), D52 (B11 direct
customers pay outside), D53 (B13 auto-cancel after 30 days). B12 is decided (D88).

| # | Question | Assumption used until answered | Blocks |
|---|---|---|---|
| B7 | Grouping "per plan per day": per **assigned plan** (hold) per UTC day, usage attributed to the day it was **observed** (15-min granularity)? | Yes | Phase 4 |
| B9 | Ledger precision for usage charges: 4 decimals per daily posting, or rounded to cents per posting? | 4 decimals stored, cents shown | Phase 4 |

## 3. Other open points

| # | Question | Assumption used until answered | Blocks |
|---|---|---|---|
| A-ACT | Activation default when the client doesn't choose; how far ahead "set date" may be | `first_use`; at most 365 days | Phase 3 |
| A-PSYNC | Price sync (D85): a `priceListSync` job (daily, and on demand by an admin) reads our reseller tariff (`listResellerTariff`) and its per-network rules (`listTariffRule`: `datarate`, TADIGs, MCC-MNC). When anything changed it creates the next price-list version **automatically** (Yesim's prices are what Yesim bills us) and alerts admins with the differences: new / changed / removed / blank networks and the active plans affected (D75). Unchanged syncs create no version. Raw rows are kept | As stated; no admin approval step | Phase 2 |
| A-REPRICE | Re-pricing a day already finalised at the zone maximum (D83): the per-network amount replaces the old lines (kept as `superseded`); the difference is booked as one `usage_reprice` ledger row (usually a credit, since the zone maximum is the highest price). An increase is taken from `available`, and anything not covered becomes outstanding (D47). Admin only, with a note | As stated | Phase 4 |
| A-WH | Webhook rate limit "high" (D39): concrete default | 1000 requests/min per IP (`WEBHOOK_RATE_LIMIT_PER_MIN`) | Phase 4 |
| A-RECON | Reconciliation (D64): implied balance = an admin-entered **opening** Yesim balance + recorded **payments** to Yesim + corrections − Yesim cost since the opening. Difference flagged above a tolerance | Tolerance `1.00` (tenant setting); one daily snapshot plus one per view | Phase 4 |
| A-CAT | With `plans` admin/staff-only (D65), resellers and assistants see the **sellable catalogue** through `GET /plans/catalogue` (allowed with `sell_esim`, `reseller_plans` or `plans` view) | As in permissions.md §4.1 | Phase 2 |
| A-ALERT | With `alerts` view-only for resellers and assistants (D65), they can't **acknowledge** their own alerts either | Read-only; admins/staff acknowledge | Phase 3 |

## 4. Questions for Yesim

Y14, Y17 and Y18 are asked through the supervisor. **Answered:** Y12 and Y13 (D67), Y15 (D85), Y16 (D87). Most others can be answered on the Yesim live test account
([live-test-plan.md](live-test-plan.md)).

| # | Question | Needed by | Assumption until answered |
|---|---|---|---|
| Y1 | Does `affectPackageToSubscriber` accept `subscriber: {subscriberId}` for a **Free** eSIM? (live-test Stage 6, D10) | Phase 3 (pool mode) | `account` mode |
| Y2 | Exact URL path(s) for V1 and V2 commands | Phase 2 | `/ocs-custo/as/v1`, V2 path from config |
| Y3 | Same base URL and paths for the live test account as for production? (Access is through our VPN's whitelisted IP, D90; production access is a hosting question, §6) | Smoke test | Same as production |
| Y5 | `listSubscriber` field names (`imsiPrefix` vs `imsi`) and paging for large accounts | Phase 3 | `prefix` style, no paging |
| Y6 | Difference between INACTIVE, DISCONNECTED and SUSPENDED | Phase 3 | "Suspend" uses SUSPENDED |
| Y7 | Full ES2+ status list, webhook retries, signing / fixed IPs, "Reseller low credit" format | Phase 4 | Store raw values; secret URL |
| Y8 | Can per-country usage be split by type? (D16) | Phase 4 | Mixed `qty`, flagged |
| Y9 | Any idempotency / client reference on `affectPackageToSubscriber`? | Phase 3 (nice to have) | None |
| Y10 | How `resellerCost` on a package is computed; is it what Yesim bills us? | Phase 4 | Yes |
| Y11 | `modifySubscriberPrepaidPackageLimits` fields: minutes or seconds? | Not in v1 | We send `null` |
| **Y14** | Is there a **bulk** way to read current usage for all packages of an account (for 15-minute metering), instead of one V2 call per eSIM? | Phase 4 | One call per eSIM per 15 min, through the limiter |
| **Y17** | `subscriberUsageOverPeriod` per-network quantities (`quantityPerOperator`, by MCC-MNC): are they complete and final for a day by the next morning, and do they match what Yesim bills per network? | Phase 4 | Yes. Until a day's report arrives its charges stay **estimated**; admins are alerted after 2 days; the day is finalised at the zone maximum after 7 days (D83) |
| **Y18** | Is the `datarate` in our reseller tariff's `listTariffRule` our cost in **€ per MB** (binary MB, D45), the same figure as "Data, €/MB" in PriceList.csv? If `listResellerTariff` returns several tariffs, which one applies to us? Does Yesim round usage (per KB, MB, session) before charging? | Phase 2 | Yes, € per binary MB; the one tariff for our reseller ID; no rounding beyond bytes |

## 4b. Before go-live

| Item | Why | Owner |
|---|---|---|
| **Review the in-house TOTP code** (`src/modules/auth/totp.ts`), or replace it with a maintained library (D95) | It was written in Phase 1 because the maintained library couldn't be loaded by our build; it passes the RFC 6238 test vectors but hasn't been reviewed by a second person | Us |

## 5. External confirmations

| Item | Owner | Needed before |
|---|---|---|
| Tax/VAT wording and rate for the configurable tenant setting (documents are based on per-MB usage charges, D88) | Accountant | Phase 5 |
| BA confirmation of the defaults D50–D53 | BA | The phase that uses each (Phase 2–5) |
| Whether packages on the live test account cost real money | Yesim | Stage 3 of the live test plan (measured there anyway) |
| Item 5 of the 2026-10-21 request (cut off): which cases are untestable with 25 eSIMs | Us | Proposed list in live-test-plan.md, to confirm |

## 6. Hosting (deferred, D89)

v1 development runs fully locally (MySQL 8.0 in Docker, backend and frontend local). These wait for the hosting
choice:

| Item | Assumption until decided | Needed before |
|---|---|---|
| Triggers on the hosted MySQL: `log_bin_trust_function_creators=1` or the host's equivalent (D38) | Required; local Docker MySQL sets the flag | Production deploy |
| Yesim access from production: Yesim only accepts whitelisted IPs, and today that's our VPN's IP (D90). Production needs this VPN or **its own whitelisted IP** | Production gets its own IP registered with Yesim | Production deploy |
| Production domain (`app.`/`api.<domain>`, D15; also the WebAuthn RP ID) | Local development uses `localhost` | Production deploy |
| Public HTTPS URL for Yesim's webhooks | A temporary tunnel to the local backend during the live test (D92) | Production deploy |

## 7. Verified on MySQL 8.0 (Phase 1, D43)

Done on local Docker MySQL 8.0.46 (`npm run test:db`): CHECKs and triggers of every phase (Prisma Migrate runs
`BEGIN ... END` bodies without `DELIMITER`), the runtime raw queries, upsert locking, grants and the provisioner
flow, `prisma migrate deploy` per database with the URL in the child environment, several Prisma clients with
the MariaDB adapter in one process, `chk_tdb_names`, and the parallel wallet test. Findings now in the docs:
`chk_rates_positive` referred to a removed column (fixed); `upsert` isn't atomic for a missing row
(schema-tenant.md §3.3); raw results return `INT UNSIGNED` as `bigint`; new MySQL users need TLS (A-DBTLS).

## 8. Design assumptions still standing

- MySQL **8.0.16+**, server `time_zone = '+00:00'`. Units are binary (1 GB = 1024³ bytes), matching Yesim's
  docs (billing too, D45).
- API base path `/api/v1`. Pagination max 100.
- New plans in v1: `throttlingActive:false`, `recurring:false`, no calls/SMS.
- Templates found in Yesim but not created by us become `draft` plans (not sellable until they have a rate).
- `yesim_api_logs` kept 90 days (D40); `audit_logs` kept indefinitely.
- One app instance runs cron (`RUN_JOBS=true`). The Yesim rate limiter is per process and per tenant.
