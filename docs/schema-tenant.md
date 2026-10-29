# Tenant database schema

One database per tenant (D22): `esim_t_<id>`, with its own MySQL user (DML only). **All business data**
lives here. The platform database is in [schema-platform.md](schema-platform.md).

- **Prisma model file:** [schema-tenant.prisma](schema-tenant.prisma): 51 models, 45 enums. It passes
  `prisma validate` (Prisma 7.10.1). Generated DDL: 51 tables, 111 foreign keys, every identifier ≤ 64
  characters (longest 60).
- **Phase 1 path:** `prisma/tenant/schema.prisma`, migrations in `prisma/tenant/migrations/` (applied to
  every tenant DB by `npm run migrate:tenants`), config `prisma/tenant/prisma.config.ts`, client generated to
  `src/generated/tenant` (`TenantPrismaClient`, only from `TenantConnectionManager`).
- **`tenant_id` stays on every business table as a second safety check.** It's an FK to the database's
  one-row `tenant` table (§1).
- Billing tables and rules: [billing.md](billing.md). Permission grants: [permissions.md](permissions.md).
- Each phase copies its models from `schema-tenant.prisma` into `prisma/tenant/schema.prisma` (see
  [architecture.md §13](architecture.md#13-database-migrations-by-phase-prisma-migrate)).

## 1. Mapping rules

| Concept | Prisma | MySQL | TypeScript |
|---|---|---|---|
| Table / column names | `@@map("snake_case")` / `@map("snake_case")` | snake_case, plural tables | models PascalCase singular, fields camelCase |
| IDs (most tables) | `Int @id @default(autoincrement()) @db.UnsignedInt` | `INT UNSIGNED AUTO_INCREMENT` | `number` |
| IDs (append-heavy: audit_logs, yesim_api_logs, webhook_events, usage_daily, usage_daily_country, notifications; platform_audit_logs) | `BigInt ... @db.UnsignedBigInt` | `BIGINT UNSIGNED` | `bigint` (serialised as string) |
| Yesim IDs (subscriber, eSIM, package, template, zone, network) | `Int @db.UnsignedInt` | `INT UNSIGNED` | `number` |
| Money | `Decimal @db.Decimal(14, 4)` | `DECIMAL(14,4)` | `Prisma.Decimal` |
| Per-MB rates | `Decimal @db.Decimal(14, 6)` | `DECIMAL(14,6)` | `Prisma.Decimal` (rates are small; 6 dp avoids rounding in the rate itself) |
| Percent | `Decimal @db.Decimal(5, 2)` | `DECIMAL(5,2)` | `Prisma.Decimal` |
| Data volume (bytes) | `BigInt @db.UnsignedBigInt` | `BIGINT UNSIGNED` | `bigint`, converted in presenters |
| Time | `DateTime @db.DateTime(3)` | `DATETIME(3)`, UTC | `Date` |
| Calendar day | `DateTime @db.Date` | `DATE` | `Date` (UTC midnight) |
| Short codes | `String @db.Char(n)` / `@db.VarChar(n)` | `CHAR` / `VARCHAR` | `string` |
| Status sets | Prisma `enum` | `ENUM(...)` | generated union types |
| Flexible payloads | `Json` | `JSON` | `Prisma.JsonValue` (narrowed in code) |
| PDF | `Bytes @db.MediumBlob` | `MEDIUMBLOB` | `Uint8Array` |

**Why `Int` IDs instead of `BIGINT` everywhere** (a change from the SQL-era plan): `INT UNSIGNED` allows ~4.29
billion rows, far beyond v1 volumes for business tables. `bigint` in TypeScript leaks into every DTO, route
param and JSON response. Only tables that can realistically grow very large keep `BigInt` IDs.

Other mapping rules:
- **Referential actions** are set explicitly on every relation: `onDelete: Restrict, onUpdate: Restrict`.
  - Prisma's defaults (`SET NULL` / `CASCADE`) would break some planned CHECK constraints: MySQL error 3823
    forbids a CHECK on a column whose FK has a CASCADE or SET NULL action.
  - They'd also silently null ownership columns. We never hard-delete or re-key business rows.
  - `onDelete: Cascade` only on pure child rows: staff_role_permissions, user_permissions, password_resets,
    webauthn_credentials, mfa_recovery_codes, zone_operators (both sides), usage_daily_country, invoice_items,
    price_sync_rows, price_list_rates.
- **Actor and history columns** (`createdByUserId`, `decidedByUserId`, `resolvedByUserId`, `issuedByUserId`,
  `actorUserId`, ...) and **denormalised copies** (`resellerId` on ledger, packages, usage, alerts) are plain
  columns **without a relation**. Users are never hard-deleted. Leaving them out avoids dozens of named
  back-relations on `User`, and the indexes stay.
- **`tenant_id` stays on every business table of the tenant schema, as a second safety check** (D22). Each
  tenant database has a one-row `tenant` table (the tenant's own platform ID, set by provisioning; a UNIQUE +
  CHECK `singleton` column forbids a second row), and every `tenant_id` is a real FK to it. A row carrying
  another tenant's ID therefore **can't be written** into this database at all. `Tenant` carries one
  back-relation list per model. Exceptions without `tenantId`: `Tenant` itself and `JobLock` (infrastructure).
- **Platform tables carry `tenant_id` only where they describe a tenant** (`tenant_databases`,
  `tenant_supplier_connections`, `login_identifiers`, migration results, platform audit).
- **Nullable unique keys:** MySQL allows many `NULL`s in a unique index, which is what we want for
  `wallet_ledger(wallet_id, type, reference_type, reference_id)` (manual adjustments are exempt) and the
  invoice `orderId` / `topupRequestId` uniques.
- **Where we need "unique per (x, maybe-null y)"** (discounts per reseller and optional plan, wallets per
  optional reseller), the SQL plan used generated columns. Prisma can't model generated columns, and would try
  to drop them on the next migration. So they're **ordinary columns** (`planKey`, `ownerKey`, default `0`),
  written by the repository, with a raw-SQL CHECK making them consistent.
- **`@updatedAt` is set by Prisma Client, not by MySQL.** The DDL has no `ON UPDATE CURRENT_TIMESTAMP`.
  Raw-SQL `UPDATE`s must set `updated_at = UTC_TIMESTAMP(3)` themselves.
- **`@default(now())`** becomes `DEFAULT CURRENT_TIMESTAMP(3)` in DDL, which follows the session time zone. So
  the MySQL server `time_zone` **must** be `+00:00`. Phase 1 checks it at boot (`SELECT @@session.time_zone`)
  and refuses to start otherwise.
- **Collation:** Prisma creates tables with `utf8mb4` / `utf8mb4_unicode_ci`. Create the database with the
  same default.
- **No foreign keys to the platform database** (D22). Grant rows store a permission module **key**,
  validated in code.
- **Install status:** `Esim.installStatusRaw` stores Yesim's exact ES2+ string and is the source of truth.
  `installStatus` (enum) is filled only through an explicit mapping of **verified** values. Unmapped values
  give `unknown` and are logged.
  - Why: the reference in `docs/D04EAE96-….pdf` shows GSMA state names (Installed, Enabled...) are not
    Yesim's webhook strings. Only `Enable` is documented.
  - The enum gained `error`, matching the GSMA "Error" state, for when a mapping is verified.

## 2. Model index

| Model | Table | Phase | Key relations | Notes |
|---|---|---|---|---|
| Tenant | tenant | 1 | parent of all | **exactly one row**: this database's tenant (ID from the platform, not autoincrement). Copies of name, currency (EUR for tenant 1), timezone. No status: that's platform-owned |
| User | users | 1 | Tenant, ResellerProfile (members), StaffRole, ResellerProfile (owner, 1:1) | roles admin/staff/reseller/assistant (**no `platform_owner`**). Username/email unique here and, through `login_identifiers`, globally (D14). `mustChangePassword`, `tokenVersion`, TOTP columns, `mfaEnrolledAt`, `webauthnUserHandle` (D32) |
| WebauthnCredential / MfaRecoveryCode | webauthn_credentials / mfa_recovery_codes | 1 | User (cascade) | passkeys and 2FA recovery codes (D32) |
| StaffRole / StaffRolePermission | staff_roles / staff_role_permissions | 1 | role -> permissions (cascade) | **staff-role grants** (D23): module key, can_view, can_manage |
| UserPermission | user_permissions | 1 | User (cascade) | **assistant toggles** (D23) |
| ResellerProfile | reseller_profiles | 1 | owner User (1:1), members | the reseller business; ownership FK target |
| PasswordReset | password_resets | 1 | User (cascade) | SHA-256 token hash |
| Setting | settings | 1 | | per-tenant key/value |
| AuditLog | audit_logs | 1 | | BigInt ID; append-only (trigger) |
| YesimApiLog | yesim_api_logs | 2 | | BigInt ID; account label |
| JobRun | job_runs | 2 | | |
| **JobLock** *(new)* | job_locks | 2 | | lease lock, replaces `GET_LOCK` |
| Zone / Country / Operator / ZoneOperator | zones / countries / operators / zone_operators | 2 | zone ↔ operator (M:N), operator -> country | coverage; countries are a flat list, no continent (D30) |
| Plan | plans | 2 | Zone | Yesim-owned vs our columns. **No fixed prices**: prices per network from the price list (D78). Optional `holdAmountOverride` (D72) |
| PriceSync / PriceSyncRow | price_syncs / price_sync_rows | 2 | sync -> rows (cascade) | each sync of Yesim's prices from the API, raw tariff rules + matched networks (D85) |
| PriceListVersion / PriceListRate | price_list_versions / price_list_rates | 2 | version -> rates (cascade), rate -> Operator | applied price lists; one current per tenant; **Yesim €/MB per network** (`costPerMb`, null = no data price = blocked network, D75). No markup stored (D76) |
| ResellerPlan | reseller_plans | 2 | ResellerProfile, Plan | |
| Discount | discounts | 2 | ResellerProfile, Plan? | `planKey` for uniqueness. % off the reseller's per-MB price, on top of the markup (D77) |
| Customer | customers | 3 | ResellerProfile? | |
| Wallet | wallets | 3 | ResellerProfile? | `ownerKey`; `balance` + `reservedAmount`; **never negative**, house wallet included (D24) |
| WalletLedger | wallet_ledger | 3 | Wallet | append-only (trigger). Types `topup`, `usage_charge`, `usage_reprice` (D83), `outstanding_recovery`, `adjustment`, `deposit` |
| **WalletHold** | wallet_holds | 3 | Wallet, Order (1:n by `sequence`), PriceListVersion? | one active per order; refills after exhaustion (D73). Amount, `basisPricePerMb`, `sizedBy` (zone_max \| plan_override, D72), status incl. `exhausted`/`ending`, consumed/posted/released |
| **UsageCharge** | usage_charges | 3 | WalletHold, Wallet, WalletLedger? (1:1) | one per hold per UTC day; `accruing` (provisional, shown as estimated, D82) -> `rated` (final) -> `posted` (D25, D78); `finalisedAtZoneMax`, `repricedAt` (D83); totals + `unpricedBytes` |
| **UsageChargeLine** | usage_charge_lines | 3 | UsageCharge (cascade), Operator? | one per network: bytes, **Yesim cost/MB, markup, discount, our price/MB**, amounts, `rateBasis`, `status` (priced/unpriced/resolved/waived) (D64, D75, D78) |
| SupplierBalanceEntry / SupplierBalanceSnapshot | supplier_balance_entries / supplier_balance_snapshots | 4 | | Yesim balance reconciliation (D64): admin-entered opening/payments/corrections; daily live-vs-implied snapshots |
| TopupRequest | topup_requests | 3 | ResellerProfile, Wallet, WalletLedger (1:1) | |
| SalesDailyCounter | sales_daily_counters | 3 | | composite PK (tenant, day) |
| SaleCap | sale_caps | 3 | | one row per Yesim account; `usedCount` changed only by conditional updates (D42) |
| IdempotencyKey | idempotency_keys | 3 | Order? | 24 h keys |
| Esim | esims | 3 | ResellerProfile?, Customer? | Yesim mirror + ownership. `suspendedBy` (D29). Install details stored; PIN/PUK not stored (read live, D28) |
| EsimPackage | esim_packages | 3 | Esim, Order?, Plan? | |
| EsimPool | esim_pool | 3 | Esim? (1:1 when sold) | pool mode only |
| Order | orders | 3 | Plan, ResellerPlan?, Esim?, Wallet, EsimPool?, Customer?, ResellerProfile?, WalletHold (1:1) | `type` new_esim \| add_plan (D26); activation mode/start (D27); desired package state; reconcile fields. No price snapshot (on the hold) |
| InventorySnapshot | inventory_snapshots | 3 | | |
| Alert | alerts | 3 | AlertRule? | relation becomes real in phase 5 (see below) |
| WebhookEvent | webhook_events | 4 | | BigInt ID |
| UsageDaily / UsageDailyCountry | usage_daily / usage_daily_country | 4 | Esim; daily -> country (cascade) | BigInt IDs |
| AlertRule | alert_rules | 5 | ResellerProfile? | |
| Invoice | invoices | 5 | ResellerProfile?, Customer?, Order?, TopupRequest?, Invoice (credit notes, self-relation) | all document types; immutable once issued |
| InvoiceItem | invoice_items | 5 | Invoice (cascade), Order?, TopupRequest?, WalletLedger? | |
| DocumentSequence | document_sequences | 5 | | composite PK (tenant, type, year) |
| Notification | notifications | 5 | User | BigInt ID |

**Phase staging detail:** `Alert.alertRuleId` exists from phase 3, but the `AlertRule` relation (and its FK)
is only added to the schema in phase 5, together with the `AlertRule` model. Phase 3's copy of `Alert` keeps
`alertRuleId` as a plain column.

<a id="raw-sql"></a>

## 3. Raw SQL

Three kinds of SQL that Prisma's schema and query API can't express:
- **Schema DDL** (CHECK constraints, triggers, a back-fill), appended to each phase's generated
  `migration.sql` (`prisma migrate dev --create-only`). See 3.1, 3.2, 3.4.
- **Runtime raw queries**, kept to the spec's "only where needed" rule: report queries and pool
  `SKIP LOCKED` (A34). The wallet `FOR UPDATE` is gone: balances change by conditional updates (D42). See 3.3. Repositories use `$queryRaw` tagged templates only.
- **Provisioning DDL** lives with the platform: [schema-platform.md §3.2](schema-platform.md#32-provisioning-sql-and-mysql-privileges).

Creating triggers on a server with binary logging needs `log_bin_trust_function_creators=1` or the
`TRIGGER` + `SUPER` privileges for the migration user. Local development uses
MySQL 8.0 in Docker with the flag set (D89). **A hosted MySQL may need `log_bin_trust_function_creators=1` or
the host's equivalent; confirm when hosting is chosen (D38).** Migrations run with the **provisioner** account, never with a tenant's runtime
user.

### 3.1 CHECK constraints (migrations)

MySQL 8.0.16+ enforces CHECKs. Prisma doesn't introspect them, so it never tries to drop them.

```sql
-- phase1_core (tenant database)
ALTER TABLE tenant ADD CONSTRAINT chk_tenant_singleton CHECK (singleton = 1);  -- with the UNIQUE: one row max
ALTER TABLE users ADD CONSTRAINT chk_users_reseller_link
  CHECK ((role IN ('reseller','assistant')) = (reseller_id IS NOT NULL));
ALTER TABLE users ADD CONSTRAINT chk_users_staff_role
  CHECK (role <> 'staff' OR staff_role_id IS NOT NULL);
ALTER TABLE staff_role_permissions ADD CONSTRAINT chk_srp_manage_implies_view
  CHECK (can_manage = 0 OR can_view = 1);
ALTER TABLE user_permissions ADD CONSTRAINT chk_up_manage_implies_view
  CHECK (can_manage = 0 OR can_view = 1);

-- phase2_catalogue
ALTER TABLE price_list_rates ADD CONSTRAINT chk_rates_positive CHECK (cost_per_mb >= 0);  -- null = blocked network passes (D75); no price column since D76
-- "active plan's zone has only priced networks" is a policy check (planPolicy.canActivate, D75), not a CHECK
ALTER TABLE discounts ADD CONSTRAINT chk_discounts_percent  CHECK (percent > 0 AND percent < 100);
ALTER TABLE discounts ADD CONSTRAINT chk_discounts_plan_key CHECK (plan_key = IFNULL(plan_id, 0));

-- phase3_money_selling
ALTER TABLE wallets ADD CONSTRAINT chk_wallets_owner      CHECK ((owner_type = 'reseller') = (reseller_id IS NOT NULL));
ALTER TABLE wallets ADD CONSTRAINT chk_wallets_owner_key  CHECK (owner_key = IFNULL(reseller_id, 0));
ALTER TABLE wallets ADD CONSTRAINT chk_wallets_amounts
  CHECK (reserved_amount >= 0 AND available_amount >= 0 AND outstanding_amount >= 0
         AND available_amount = balance - reserved_amount);  -- never negative, house wallet too (D24, D42, D47)
ALTER TABLE sale_caps ADD CONSTRAINT chk_sale_caps_used CHECK (used_count >= 0);
ALTER TABLE wallet_holds ADD CONSTRAINT chk_holds_amounts
  CHECK (amount > 0 AND consumed_amount >= 0 AND posted_amount >= 0 AND posted_amount <= consumed_amount);
ALTER TABLE wallet_holds ADD CONSTRAINT chk_holds_waiting_clean
  CHECK (status <> 'waiting' OR (consumed_amount = 0 AND posted_amount = 0) OR consumed_amount > 0); -- usage on a waiting hold is allowed but alerted (billing §8.3)
ALTER TABLE usage_charges ADD CONSTRAINT chk_uc_amounts CHECK (amount >= 0 AND cost_amount >= 0 AND uncollected_amount >= 0);
ALTER TABLE usage_charges ADD CONSTRAINT chk_uc_posted  CHECK ((status = 'posted') = (ledger_entry_id IS NOT NULL));
ALTER TABLE wallet_ledger  ADD CONSTRAINT chk_ledger_amount  CHECK (amount <> 0);
ALTER TABLE topup_requests ADD CONSTRAINT chk_topup_amount   CHECK (amount > 0);

-- phase5_alerts_documents
ALTER TABLE invoices ADD CONSTRAINT chk_inv_number_when_issued CHECK ((status = 'issued') = (number IS NOT NULL));
ALTER TABLE invoices ADD CONSTRAINT chk_inv_credit_note_ref    CHECK (doc_type <> 'credit_note' OR references_invoice_id IS NOT NULL);
ALTER TABLE invoices ADD CONSTRAINT chk_inv_receipt_topup      CHECK (doc_type <> 'receipt' OR topup_request_id IS NOT NULL);
ALTER TABLE invoices ADD CONSTRAINT chk_inv_statement_period   CHECK (doc_type <> 'statement' OR (period_start IS NOT NULL AND period_end IS NOT NULL));
```

None of these columns has a CASCADE/SET NULL foreign key (§1), so MySQL accepts them.

### 3.2 Triggers (migrations)

```sql
-- tenant phase1_core: the tenant row's id never changes
CREATE TRIGGER trg_tenant_id_fixed BEFORE UPDATE ON tenant FOR EACH ROW
BEGIN
  IF NEW.id <> OLD.id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'tenant.id is fixed';
  END IF;
END;

-- tenant phase1_core: audit log is append-only
CREATE TRIGGER trg_audit_logs_no_update BEFORE UPDATE ON audit_logs FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit_logs is append-only';
CREATE TRIGGER trg_audit_logs_no_delete BEFORE DELETE ON audit_logs FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit_logs is append-only';

-- phase3_money_selling: ledger is append-only
CREATE TRIGGER trg_ledger_no_update BEFORE UPDATE ON wallet_ledger FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'wallet_ledger is append-only';
CREATE TRIGGER trg_ledger_no_delete BEFORE DELETE ON wallet_ledger FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'wallet_ledger is append-only';

-- phase5_alerts_documents: issued documents are immutable (D12)
CREATE TRIGGER trg_invoices_immutable_upd BEFORE UPDATE ON invoices FOR EACH ROW
BEGIN
  IF OLD.status = 'issued' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'issued documents are immutable';
  END IF;
END;
CREATE TRIGGER trg_invoices_immutable_del BEFORE DELETE ON invoices FOR EACH ROW
BEGIN
  IF OLD.status = 'issued' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'issued documents are immutable';
  END IF;
END;
-- same pattern for invoice_items BEFORE INSERT / UPDATE / DELETE, checking the parent:
--   IF (SELECT status FROM invoices WHERE id = COALESCE(NEW.invoice_id, OLD.invoice_id)) = 'issued' THEN SIGNAL ...
```

Notes:
- The draft -> issued transition is one UPDATE in which `OLD.status = 'draft'`, so the trigger allows it.
- FK cascades don't fire MySQL triggers. Deleting a **draft** cascades its items, and issued ones can't be
  deleted at all.
- To verify in Phase 1 on a real MySQL: that Prisma Migrate runs `BEGIN ... END` trigger bodies from
  `migration.sql` without a `DELIMITER` directive. Fallback: create the compound triggers from a small
  post-migrate script (`prisma db execute --file`).

### 3.3 Runtime queries

**Rule (D42):** every balance and counter change is **one conditional update** inside the transaction:
`updateMany({ where: { id, ..., <condition> }, data: { <increments> } })`, then require `count === 1`.
**Never read-then-write.** Prisma `updateMany` with `increment`/`decrement` is a single `UPDATE ... SET x = x
+ ? WHERE ...` statement, so no row is read first and no raw SQL is needed.

Runtime raw SQL is left for only two cases: pool `SKIP LOCKED` (A34) and heavy reports. All queries run on the
**tenant** client for the scope's tenant. The platform database has no runtime raw queries.

| Repository method | Implementation | Raw? |
|---|---|---|
| `WalletRepository.reserve(walletId, x)` | `wallet.updateMany({ where: { id, tenantId, availableAmount: { gte: x } }, data: { availableAmount: { decrement: x }, reservedAmount: { increment: x } } })`. Count 1 = reserved, 0 = not enough (waiting) | no |
| `WalletRepository.release(walletId, r)` | `updateMany({ where: { id, tenantId, reservedAmount: { gte: r } }, data: { reservedAmount: { decrement: r }, availableAmount: { increment: r } } })`, count must be 1 | no |
| `WalletRepository.postWithinHold(walletId, x)` | `updateMany({ where: { id, tenantId, reservedAmount: { gte: x } }, data: { balance: { decrement: x }, reservedAmount: { decrement: x } } })` | no |
| `WalletRepository.debitAvailable(walletId, y)` | `updateMany({ where: { id, tenantId, availableAmount: { gte: y } }, data: { balance: { decrement: y }, availableAmount: { decrement: y } } })`. Overshoot, negative adjustments | no |
| `WalletRepository.credit(walletId, x)` | `update({ data: { balance: { increment: x }, availableAmount: { increment: x } } })`: an unconditional increment can't go below zero | no |
| `WalletRepository.recoverOutstanding(walletId, o)` | `updateMany({ where: { outstandingAmount: { gte: o }, availableAmount: { gte: o } }, data: { balance: −o, availableAmount: −o, outstandingAmount: −o } })` | no |
| `SaleCapRepository.take(accountId, cap)` / `.give(accountId)` | `saleCap.updateMany({ where: { yesimAccountId, usedCount: { lt: cap } }, data: { usedCount: { increment: 1 } } })` / `{ usedCount: { gt: 0 } }` decrement. Row created on first use (P2002 = exists) | no |
| `SalesCounterRepository.take(tenantId, day, limit)` | `salesDailyCounter.updateMany({ where: { tenantId, day, attempts: { lt: limit } }, data: { attempts: { increment: 1 } } })`; row created on first use of the day | no |
| `EsimPoolRepository.reserveNext` (pool mode) | `$queryRaw`: `SELECT id, yesim_subscriber_id FROM esim_pool WHERE tenant_id = ${t} AND status = 'available' ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED`, then a conditional `updateMany({ where: { id, status: 'available' } })` | **yes**: Prisma has no `SKIP LOCKED` (A34) |
| `DashboardRepository.*` / exports | `GROUP BY DATE_FORMAT(...)`, top-N, revenue-vs-cost from `usage_charges` | **yes** (spec's example) |
| `WalletHoldRepository.waitingForWallet` | `findMany({ where: { tenantId, walletId, status: 'waiting' }, orderBy: [{ queuedAt: 'asc' }, { id: 'asc' }] })`: a read of **candidates** only; each is then funded by `reserve` + `walletHold.updateMany({ where: { id, status: 'waiting' } })` (count 0 = someone else took it) | no |
| `UsageChargeRepository.accrue` | get-or-create the (hold, day) row (`create`, P2002 = exists), then `usageCharge.updateMany(... increment ...)` + `walletHold.updateMany({ where: { id, billedBytes: <previous> } })` (count 0 = a parallel meter won: skip) | no |
| `UsageChargeRepository.markPosted` | `usageCharge.updateMany({ where: { id, status: 'accruing' } })`, count must be 1 | no |
| `TopupRequestRepository.decide` | `updateMany({ where: { id, tenantId, status: 'pending' }, data })`; `count !== 1` -> 409 | no |
| `InvoiceRepository.claimDraft` | `updateMany({ where: { id, tenantId, status: 'draft' }, data: { updatedAt: now } })` as the first statement of the issue tx | no |
| `DocumentSequenceRepository.next` | `documentSequence.updateMany({ ... lastNumber: { increment: 1 } })`; count 0 = first use: `create({ lastNumber: 1 })`, and on P2002 (a parallel first use won) repeat the increment. The updated row stays locked until commit -> number | no |
| `JobLockRepository.acquire / heartbeat / release` | `create` (P2002 = exists) -> `updateMany({ where: { lockKey, lockedUntil: { lt: now } } })`; heartbeat and release by `lockKey + ownerId` | no |
| `UsageRepository.upsertDays` (daily reports) | `upsert` per (eSIM, day) and per country, in batched transactions | no |

**Concurrency proof (D43):** Phase 1 starts with an integration test on MySQL 8.0 (Docker) that runs many
parallel reserves, postings, releases and credits on one wallet and then checks every invariant
([billing.md §2](billing.md#2-terms-and-invariants)). Done: `test/db/wallet-concurrency.db-spec.ts`.

**Verified on MySQL 8.0.46 (Phase 1, `test/db/mysql-verification.db-spec.ts`):**
- **Prisma `upsert` is not atomic on MySQL when the row doesn't exist yet**: Prisma reads, then inserts. In
  the test, 9 of 10 parallel first-use upserts failed with P2002. On an existing row the increment is atomic
  and the row stays locked until commit. So every "row created on first use" (sale cap, daily counter,
  usage charge, document sequence) creates the row and treats P2002 as "exists, now update"; none relies
  on `upsert` for correctness.
- **Raw query results return `INT UNSIGNED` as `bigint`**: repositories convert IDs with `Number(...)`.
- **A stale read is a lost race, not a broken invariant.** Posting and release read a hold, then run the
  wallet's conditional update first (statement order wallet -> hold). If the wallet update finds too little
  reserved money, re-read the hold: changed = another transaction won (skip); unchanged = a real invariant
  breach (alert).

### 3.4 Migration SQL (schema DDL, not runtime queries)

| Migration | Hand-written SQL appended to the generated `migration.sql` |
|---|---|
| tenant `phase1_core` | tenant singleton CHECK + fixed-id trigger; CHECKs on users/permissions (3.1); append-only triggers on `audit_logs` (3.2) |
| `phase2_catalogue` | CHECKs on price-list rates/discounts |
| `phase3_money_selling` | CHECKs on wallets/holds/usage charges/ledger/top-ups; append-only triggers on `wallet_ledger`; back-fill `INSERT INTO wallets (...) SELECT ... FROM reseller_profiles` + the tenant's house wallet (runs once per tenant database) |
| `phase5_alerts_documents` | CHECKs on invoices; immutability triggers on `invoices` / `invoice_items` |

## 4. Model notes

**Users and resellers.**
- `User.resellerId` and `ResellerProfile.ownerUserId` point at each other. The `chk_users_reseller_link` CHECK
  requires a reseller user to have `resellerId`, so the create transaction runs in this order:
  1. profile with `ownerUserId = null`;
  2. user;
  3. set the owner.
- Usernames and emails are globally unique (D14).
- `tokenVersion` bump = all sessions invalid.
- `mustChangePassword` is enforced by `JwtAuthGuard`.
- No `platform_owner` in tenant databases: those accounts live in the platform database (`platform_users`).

**Settings** (known keys, typed and validated in `SettingsService`):
- `daily_sale_limit` (capped by env `YESIM_DAILY_SALE_LIMIT` and the tenant supplier row);
- `low_stock_threshold`, `house_wallet_low_balance_threshold` (default `"0.00"` = off; A9 superseded),
  `pool_low_threshold`;
- `usage_alert_thresholds`;
- `document_prefixes` (`INV`/`RCP`/`STM`/`CRN`), `tax_rate`, `tax_wording` (D88);
- `invoice_footer`, `company_details`, `notification_emails`.

**Pricing inputs (D76–D79).**
- `reseller_profiles.markup_percent`: per reseller, set from the tenant setting
  `default_reseller_markup_percent` at creation, editable by admins only, every change audit-logged; applies
  to usage rated after it's saved.
- Discounts: per reseller, optionally per plan, on top of the markup; the most specific wins.
- Tenant settings: `retail_markup_percent` (direct sales), `zone_price_spread_warning_ratio` (default 3.0,
  warning only, D84), `default_reseller_markup_percent`.
- Usage rating (D83): `usage_rating_alert_days` (default 2), `usage_rating_finalise_days` (default 7).

**Zones (D75).** Zones used by our plans must contain only priced networks. Zones we create via
`createLocationZone` are marked `created_by_us`.

**Plans.**
- Yesim-owned columns are overwritten by `catalogSync`, create and `modifyPPTCore`. Our columns (display name,
  description, status) never are.
- Only `active` plans are sellable. A plan can be activated only if every network in its zone has a price in
  the current price list.
  `draft` = synced but not yet rated. `retired` = deleted in Yesim.
- **No prices on the plan.** Prices per network come from `price_list_rates`; the hold is plan data × the
  zone's highest price for the buyer, or `hold_amount_override` (D72). See
  [billing.md §3](billing.md#3-pricing-d76d80).

**Price lists** (D33, D78, D85). Prices are synced from Yesim's API (`priceListSync`). Each sync stores every
tariff rule raw, matched to a network (TADIG / Yesim network ID). A sync that changes prices creates the next
`price_list_versions` row (one `is_current` per tenant, switched in the same transaction) with **Yesim €/MB
per network**; an unchanged sync creates none.
The layout reference and test fixture is `docs/reference/PriceList.csv`. A blank price is stored as null and blocks the network
(D75). There's no markup in the price list (D76). Old versions are kept because usage lines and holds
reference them.

**Discounts.**
- One rule per (reseller, plan-or-all) via `planKey`.
- The most specific active rule in its validity window wins. No stacking.
- Price per MB for a network = Yesim cost × (1 + reseller markup %) × (1 − discount %), applied by
  `PricingService` (D77, D78).

**Wallets, holds, usage charges and ledger** (D24, D25; full design in [billing.md](billing.md)).
- `balance` = sum of the ledger. `reserved_amount` = the sum over active holds of `amount − posted`.
  `available_amount` = `balance − reserved` (stored, so a conditional update can test it, D42).
  `outstanding_amount` = usage that couldn't be charged (D47). The CHECK keeps all of them ≥ 0 on **every**
  wallet: no wallet goes negative, the house wallet included. `billingVerify` recomputes them nightly.
- Ledger types: `topup` (+), `usage_charge` (−, one per hold per day), `usage_reprice` (±, admin re-pricing of a
  day finalised at the zone maximum, D83), `outstanding_recovery` (−, from the next credit), `adjustment` (±),
  `deposit` (+, house wallet). No `purchase`, no `refund`. Append-only (trigger). The unique key prevents a double post per
  reference.
- `wallet_holds`: per order, `sequence` (refills, D73); amount sized by the zone's highest price or the plan
  override (D72); status `waiting`/`active`/`exhausted`/`ending`/`settled`/`released`/`cancelled`;
  `queued_at` for the funding queue.
- `usage_charges`: unique (hold, UTC day); accrued provisionally every ~15 minutes at the zone's highest
  price (shown as **estimated**, D82), re-priced per network from Yesim's daily per-network usage, then posted
  once. A late report keeps the day estimated; after `usage_rating_finalise_days` it's finalised at the zone
  maximum (`finalised_at_zone_max`) and can be re-priced later by an admin (D83). Superseded lines stay for
  history.
- `usage_charge_lines`: one per network per charge. Each line records Yesim's cost per MB, the markup and
  discount used, and our price per MB at rating time (D64, D78), so revenue, Yesim cost and profit (per
  network, country, eSIM, reseller) are plain `GROUP BY`s. Unpriced lines have no amount and wait for admin
  review (D75).
- `wallet_holds`: several per order over time (`sequence`): when charged cost reaches the hold, it's
  `exhausted`, the plan is blocked, and a refill hold queues (D73). Only one is `active` at a time.
- **Yesim reconciliation (D64):** `supplier_balance_entries` (one `opening` per Yesim account, then
  `payment`s and `correction`s; never edited) and `supplier_balance_snapshots` (live balance, implied balance,
  difference). Implied = opening + payments + corrections − Σ `cost_amount` since the opening
  ([billing.md §18](billing.md#18-yesim-cost-tracking-and-reconciliation)).

**Wallet top-up requests** (D26: "top-up" is the wallet only). Approval = `updateMany(... status: 'pending')`
(count 0 -> 409), then the ledger `topup` credit, outstanding recovery first (D47), the funding queue for that
wallet, and (from phase 5) the receipt, all in one transaction.

**Sale guards** (D18):
- `SalesDailyCounter` counts Yesim attempts (new eSIM and add plan) per tenant per UTC day. The effective
  limit is min(setting, tenant supplier connection, env). +1 only through a conditional update (D42).
- `SaleCap.usedCount` counts `new_esim` orders in pending / completed / needs_check per Yesim account. +1 at
  order creation and −1 when an order fails, only through conditional updates. `billingVerify` recounts it
  from orders nightly and alerts on any drift.

**Idempotency keys** (D13):
- Unique per (user, key), expire after 24 h; the housekeeping job purges them.
- 422 for a different body, 409 while in progress, replay = the order's current state + original status.
- A key is released if the request fails before any side effect. Low balance is not a failure: the plan
  waits for funds (D24, D46).

**Esims and packages.**
- `esims` holds only sold eSIMs. Stock counts come from `inventory_snapshots`.
- **D28:** SM-DP+ address, activation code and LPA string are stored and shown to users with `esims:view`.
  PIN/PUK are **read live** from Yesim on request, **never stored**, and every view is audit-logged (D56).
- `suspended_by` records who suspended the eSIM (`reseller`, `admin`, `rule`). Resellers lift only their own;
  `admin` and `rule` suspensions are lifted by admin/staff (D57). END_OF_LIFE is set by admins with a typed
  confirmation, and only Yesim can reverse it (D58); if Yesim re-enables an eSIM, the mirror follows.
- `EsimPackage.state` is a cached reading of Yesim fields:
  - blocked if `!yesimActive`;
  - expired if past `expiresAt`;
  - depleted if used ≥ limit;
  - pending if not activated;
  - otherwise active.

**Orders.**
- `type`: `new_esim` | `add_plan` (D26). `channel`: `reseller` | `direct` (house wallet).
- `status`: `awaiting_funds` (add plan waiting for money, **nothing at Yesim yet**, D46), `pending`,
  `completed`, `failed`, `needs_check`, `cancelled` (owner/admin, or automatically after
  `WAITING_PLAN_CANCEL_DAYS`, D53).
- `retail_amount`: for direct sales, what the end customer paid us outside the platform (D52).
- Money is on the order's hold (`wallet_holds`), not on the order.
- `activation_mode` `now` | `first_use` | `date` (+ `activation_start`), D27.
- Desired package state: `package_should_be_active`, `admin_blocked`, `rule_suspended` (billing §7.3).
- `yesimAccountId` scopes the total cap.
- `selectionMode` is `account` | `pool` | `subscriber` (add plan).
- Reconcile fields: `needsCheckSince`, `resolution`, `resolvedByUserId`, `resolutionNote`,
  `reconcileAttempts`, `lastReconcileAt`.
- `supplierResponse` holds the raw sale answer. It's secret and never returned raw.

**Esim pool** (pool mode only, D1). Status meanings:
- `reserved`: held by an in-flight or `needs_check` order.
- `quarantined`: an eSIM-specific definite failure (codes 6, 11, 12, 14, 17), or found non-FREE during
  reconcile. Admin can release it.
- `gone`: no longer FREE at Yesim and not sold by us.

Reservation uses `FOR UPDATE SKIP LOCKED`.

**Usage.**
- `usage_daily` keeps exact per-type daily totals and the day's `supplierCost`.
- `usage_daily_country.dataBytes` is data-only when Yesim splits by type. Otherwise it's the mixed `qty`, with
  `includesOtherTypes = true` (D16).

**Webhooks.** `dedupeKey` = SHA-256 of the canonical payload (Yesim sends no event ID). A duplicate hits the
unique key and gets `{"result":{"code":0,"msg":"OK"}}` without reprocessing.

**Alerts.**
- `dedupeKey` (e.g. `usage:pkg:4812:80`) prevents duplicates.
- Built-in types from phase 3: `order_needs_check`, `house_wallet_low`, `pool_low`, `low_stock`,
  `plan_waiting_funds`, `package_state_drift`, `unfunded_usage`, `uncollected_usage` (billing).
- `usage_threshold` from phase 4. Configurable rules in phase 5.

**Documents (D12).**
- One `Invoice` model for invoice / receipt / statement / credit note.
- **Numbering:**
  - `number` is null while draft; set at issue from `DocumentSequence`, locked in the issuing transaction, so
    numbers are gap-free per tenant + type + year (A13);
  - format `{prefix}-{YYYY}-{seq:06}`.
- **Issuing:** the PDF is rendered once at issue and stored with its SHA-256 (A15). Issued = immutable
  (trigger + repository). Corrections only via a `credit_note` referencing the original. The sum of credit
  notes can't exceed the original's total.
- **Uniqueness:** one invoice per order, one receipt per wallet top-up (unique keys; NULLs ignored).
- **What invoices bill:** statements and invoices are based on the per-MB usage charges, per plan per day
  ([billing.md §17](billing.md#17-documents-and-reports), D88); tax wording is a tenant setting. Item types: `usage_charge`,
  `topup`, `adjustment`, `credit`, `other`.

## 5. Dashboard query paths

| Report | Source | Index | How |
|---|---|---|---|
| Daily / monthly usage | usage_daily | (tenant_id, reseller_id, usage_date) / (tenant_id, usage_date) | raw `GROUP BY DATE_FORMAT` |
| Usage by country | usage_daily_country | (tenant_id, usage_date, country_iso2) | Prisma `groupBy` (by country) |
| Top 10 eSIMs | usage_daily | (tenant_id, reseller_id, usage_date) | raw `SUM ... ORDER BY ... LIMIT 10` |
| eSIM status breakdown | esims + esim_packages + latest inventory_snapshot | (tenant_id, reseller_id, status), (tenant_id, state, expires_at) | Prisma `groupBy` + one snapshot query |
| Plan types sold | orders (new_esim + add_plan) | (tenant_id, plan_id, created_at) | Prisma `groupBy` |
| Transactions over time | wallet_ledger | (tenant_id, reseller_id, created_at) | raw `GROUP BY DATE_FORMAT` |
| Revenue & profit (admin) | usage_charges (amount vs cost_amount) | (tenant_id, reseller_id, usage_date) | raw `GROUP BY` |
| Holds / reserved (admin, reseller own) | wallet_holds | (tenant_id, resellerId, status) | Prisma `groupBy` |
| Per-eSIM usage | usage_daily | UQ (esim_id, usage_date) | Prisma `findMany` |

## 6. Changes

| Change | Why |
|---|---|
| `wallets.available_amount`, `outstanding_amount`; ledger type `outstanding_recovery`; `orders.status` `awaiting_funds`/`cancelled`, `retail_amount`; `sale_cap_locks` -> `sale_caps.used_count` | D42, D46, D47, D52 |
| `users.permissions_version`, `tenant.grants_version` | D55 |
| `supplier_balance_entries`, `supplier_balance_snapshots` | D64 |
| `usage_charge_lines` (per network: cost, markup, discount, price); `price_list_rates` keyed by network, no markup; `reseller_profiles.markup_percent`; `plans.hold_amount_override`; `zones.created_by_us`; holds with `sequence`, `exhausted`, `ending`; usage charge status `rated` | D72–D80 |
| `price_imports` -> `price_syncs` (prices from Yesim's API); ledger type `usage_reprice`; usage line status `superseded`; `usage_charges.finalised_at_zone_max`, `repriced_at` | D83, D85 |
| `wallet_holds`, `usage_charges`; `wallets.reserved_amount`, `credit_limit` removed; ledger types `usage_charge`/`deposit`, no `purchase`/`refund`; `OrderStatus.refunded` removed | D24/D25 per-MB billing with holds |
| `OrderType.topup` -> `add_plan`; `InvoiceItemType.refund` -> `usage_charge` | D26, D24 |
| `orders.activation_mode/start`, desired package state columns; price snapshot moved to the hold | D27, D24 |
| Plan prices removed; `price_imports`, `price_import_rows`, `price_list_versions`, `price_list_rates` | D24, D33 |
| `esims.suspended_by` | D29 |
| `countries.continent` removed | D30 |
| `webauthn_credentials`, `mfa_recovery_codes`, `users.mfa_enrolled_at`, `users.webauthn_user_handle` | D32 |
| One platform DB + one DB per tenant; two Prisma schemas and clients (D22) | Physical tenant isolation |
| Tenant DB `tenant` table: one row, fixed ID; `tenant_id` columns kept as FKs to it | A wrong tenant ID can't be written into a tenant DB |
| `tenants.status`, `slug` moved to the platform registry | One source of truth for tenant state |
| `Role` loses `platform_owner`; `platform_users` in the platform DB | Platform owners have no tenant |
| `login_identifiers` directory | Keeps usernames/emails globally unique (D14) across databases; login needs no tenant field |
| Yesim connection per tenant in `tenant_supplier_connections` (token encrypted, D44) | Jobs and sales use each tenant's own supplier settings |
| IDs `INT UNSIGNED` (BigInt only on 6 append-heavy tables) | Avoid `bigint` in every DTO/JSON; ample headroom |
| Generated columns `plan_key` / `owner_key` -> plain columns + CHECK | Prisma can't model generated columns (it would drop them) |
| `GET_LOCK` -> `job_locks` lease table | Prisma's pool can't pin a session for a job's lifetime |
| `schema_migrations` -> Prisma's `_prisma_migrations` | Prisma Migrate |
| Explicit `Restrict/Restrict` referential actions | MySQL 3823 (CHECK vs CASCADE/SET NULL FKs); no silent nulling |
| Actor/history columns without relations | Avoid dozens of back-relations; users never hard-deleted |
| Append-only triggers on `audit_logs` and `wallet_ledger` | "Never update/delete" enforced in the DB, not just by convention |
| `InstallStatus` gains `error`; `installStatusRaw` is the source of truth | ES2+ reference: Yesim strings ≠ GSMA names |
| `updated_at` maintained by Prisma, not MySQL | Raw UPDATEs must set it explicitly |
