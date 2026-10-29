# Permissions

Design for **D23**, together with D11 (`team` / `assistants`), D3, D28 and D29 (eSIM rules), and D22
(platform vs tenant DB). Guards and request flow: [architecture.md §5](architecture.md#5-request-pipeline).
Routes and their decorators: [endpoints.md](endpoints.md).

## 1. Four questions, four mechanisms

| Question | Mechanism | Where |
|---|---|---|
| Is this role allowed this action at all? (RBA) | `@Roles(...)` + `RolesGuard` | route decorator |
| Does this user have this feature, at view or manage level? (ABA, feature) | `@RequirePermission(module, level)` + `PermissionsGuard`, using the **effective permission** (§3) | route decorator |
| Which rows may this user see? (ABA, data) | `ScopeService` -> repository `where` | repositories |
| May this user do this to **this** row? (ABAC) | `*.policy.ts` (§6) | services, after a scoped load |

Levels: `none < view < manage`. `manage` implies `view`.

## 2. Where each piece lives (D23)

| Piece | Database | Table | Owned by |
|---|---|---|---|
| **Catalogue**: the list of permission modules | platform | `permission_modules` | **code** (`src/config/permission-catalogue.ts`), synced on deploy |
| **Tenant envelope**: which modules a tenant has, and up to which level | platform | `tenant_features` | platform owner |
| **Role envelopes**: the most each role can ever have, per module | platform | `role_envelopes` | defaults from code; editable by the platform owner |
| **Staff role grants** | tenant | `staff_role_permissions` | tenant admin |
| **Assistant toggles** | tenant | `user_permissions` | the assistant's reseller (or admin) |

There are no foreign keys across databases. Grants store the module **key** (`esims`); keys are validated
against the catalogue when written, and unknown or retired keys are ignored when read.

### 2.1 Catalogue sync

- `src/config/permission-catalogue.ts` is the single definition: `key`, label, description, sort order, and
  the default level per role (the role-envelope seed).
- `npm run permissions:sync` runs in the deploy pipeline **after `migrate:platform`, before the new code
  starts**:
  1. Upsert every catalogue module (label, description, order, `is_active = true`, `catalogue_hash`).
  2. Modules no longer in code: `is_active = false`, never deleted.
  3. `role_envelopes`: insert default rows for **new** modules only. Existing rows are never overwritten,
     because the platform owner may have changed them.
  4. `tenant_features`: new modules are added to **no** tenant automatically, except where the module is
     flagged `defaultForAllTenants` in code (assumption: all v1 modules are, so tenant 1 gets everything).
- **Boot check:** the API compares the code's catalogue hash with the platform DB. If they differ, it refuses
  to start: the sync was skipped.

## 3. Effective permission

```
effective(user, module) = min( tenantEnvelope(tenant, module),
                               roleEnvelope(role, module),
                               grant(user, module) )
```

| Role | `grant(user, module)` |
|---|---|
| `admin` | `manage` for every module (implicit, no rows) |
| `staff` | the staff role's row in `staff_role_permissions` (missing row = `none`) |
| `reseller` | `manage` for every module (implicit; the reseller **role envelope** is what limits it) |
| `assistant` | `min(toggle in user_permissions, effective(their reseller, module))`, so an assistant never exceeds their reseller (spec §4). The assistant envelope already excludes `team` |
| `platform_owner` | no tenant permissions at all (it has no tenant, D22) |

- **Calculated on every request, never copied** (D23). `EffectivePermissionsService.forUser(user)` reads:
  - the tenant envelope (platform DB, one indexed query by `tenant_id`);
  - the role envelope (platform DB; for an assistant, also the reseller envelope);
  - the grants (tenant DB).

  Nothing is written back, no table holds effective permissions, and nothing is copied into tenant DBs.
- **In-memory cache with immediate invalidation (D55).** The computed result may be cached per user, keyed by
  four versions. Each is bumped **in the same transaction** as the change it tracks:

  | Version | Where | Bumped by |
  |---|---|---|
  | `users.permissions_version` | tenant DB | the user's role or staff role changing, assistant toggles |
  | `tenant.grants_version` | tenant DB (singleton row) | any staff-role grant change |
  | `tenants.features_version` | platform DB | any `tenant_features` change |
  | `platform_meta.role_envelopes_version` | platform DB | any `role_envelopes` change |

  - Each request reads the current versions: the user and tenant ones come with the user row
    `JwtStrategy` already loads; the platform ones are one small indexed read.
  - If any version differs from the cached entry's, the cache recomputes.
  - **Maximum TTL 60 seconds** as a backstop.
- **Shrinking an envelope needs no data migration.** Grants above the new envelope stay stored but have no
  effect, and come back if the envelope grows again. The UI shows them as "not available".
- **Writing grants is validated** against the writer's view of the envelopes:
  - a staff role can't be given more than `tenant envelope ∩ staff envelope`;
  - assistant toggles can't exceed `effective(reseller)`.

  Anything above returns 400 `GRANT_ABOVE_ENVELOPE`.
- `GET /auth/me` and `GET /permissions/modules` return the effective permissions, plus (for editors) the
  envelopes, so the frontend can grey out what can't be granted.

## 4. Catalogue v1 and default role envelopes

`M` = manage, `V` = view, `-` = none. Defaults seeded into `role_envelopes`; tenant 1's envelope is `M`
everywhere.

| Module | admin | staff | reseller | assistant | Notes |
|---|---|---|---|---|---|
| dashboard | V | V | V | V | |
| esims | M | M | M | M | resellers: suspend/reactivate own only (policy §6). Includes PIN/PUK + manual install details at `V` (D28) |
| usage | V | V | V | V | includes CSV/PDF export (D31) |
| inventory | M | M | - | - | tenant only |
| alerts | M | M | V | V | only admins/staff set rules (D65) |
| plans | M | M | - | - | **real (Yesim) plans** (D65). Sellers still see the sellable catalogue through `sell_esim` / `reseller_plans` (§4.1) |
| reseller_plans | V | V | M | M | **new (D65):** a reseller's own plans (name + selling price, informational, D48). The assistant column is an upper limit |
| price_lists | M | M | V | V | **(D33, D78, D85).** `M` = view syncs and run a price sync from Yesim's API (Yesim €/MB per network); `V` = download **your own** prices per network and per plan. Resellers never see Yesim cost |
| coverage | V | V | V | V | |
| discounts | M | M | V | V | per reseller, optionally per plan, on top of the markup (D77). Resellers see only their own |
| resellers | M | M | - | - | includes each reseller's **markup %**, which only **admins** can change (`@Roles('admin')`, D76); staff see it read-only |
| customers | M | M | M | M | |
| assistants | V | V | - | - | admin/staff overview only (D11, D65); resellers manage theirs through `team` |
| team | - | - | M | - | reseller's own assistants (D11) |
| wallets | M | M | V | V | holds and reserved shown at `V` (D24) |
| transactions | V | V | V | V | |
| topup_requests | M | M | M | M | wallet top-ups only (D26). One module; the policy separates approve/reject (admin/staff) from create/cancel (reseller/assistant) (D66) |
| invoices | M | M | V | V | |
| users | M | M | - | - | |
| staff_roles | M | V | - | - | |
| settings | M | V | - | - | |
| yesim_connection | M | V | - | - | |
| audit_log | V | V | - | - | |
| sell_esim | M | M | M | M | new eSIM **and** add plan |
| profit_reports | M | V | - | - | **new (D64, D65):** revenue, profit, Yesim cost, reconciliation (`M` = record Yesim balance entries). The revenue/profit dashboard chart uses this module, not `dashboard`. Staff column is an upper limit |

The **staff** column is an envelope, not a grant: each staff role still gets only what its rows say. Changes of
D65 (2026-10-28): `plans` split from `reseller_plans`; `alerts` view-only for resellers and assistants;
`assistants` view-only for admin/staff; new `profit_reports`.

### 4.1 Who sees which plans

- **`GET /plans/catalogue`** lists the **sellable** plans: active, with the caller's per-MB price and maximum
  cost. Allowed with any of `sell_esim:view`, `reseller_plans:view` or `plans:view`. That's how resellers and
  assistants see what they can sell, and what their reseller plans can build on, without the `plans` module.
- **Everything else under `/plans`** (list with Yesim cost, create, edit, status, sync) needs `plans` and is
  admin/staff only.

## 5. Data scope (unchanged)

`ScopeService.forUser(user)` -> `{ kind: 'tenant', tenantId }` (admin, staff) or
`{ kind: 'reseller', tenantId, resellerId }` (reseller, assistant). Repositories filter by it. Out of scope =
**404**, never 403. Jobs and webhooks use `ScopeService.system(tenantId, job)`. Tenant isolation itself is
physical (D22; architecture §10, §14).

## 6. Resource policies (ABAC)

Pure functions in `*.policy.ts`, checked in the service after the row is loaded through the scoped
repository. A denial is 403 with a reason code, or 409 for a state conflict.

| Policy | Rule | Used by |
|---|---|---|
| `esimPolicy.canSuspendOrReactivate` | tenant kind; or reseller kind owning the eSIM. Not `END_OF_LIFE`. Suspending records `suspended_by`. **Resellers may reactivate only their own suspensions** (`suspended_by = 'reseller'`); admin and alert-rule suspensions are lifted only by admin/staff (D57) | suspend, reactivate |
| `esimPolicy.canSetStatus` | admin; target status ∈ {ACTIVE, INACTIVE, DISCONNECTED, SUSPENDED, END_OF_LIFE}; **current status ≠ END_OF_LIFE** (only Yesim can reverse it, D29, D58). `END_OF_LIFE` needs a reason and a **typed confirmation** (`confirmation` = the eSIM's ICCID) | PATCH /esims/:id/status |
| `esimPolicy.canViewCredentials` | `esims:view` and in scope (D28). PIN/PUK read live, never stored, every view audit-logged (D56) | GET /esims/:id/credentials, install details on GET /esims/:id |
| `esimPolicy.canChangePackage` | tenant kind (admin/staff) only, D3. DTO requires `reason`. A limit increase needs the funds (billing §16) | extend, limits, block, unblock |
| `esimPolicy.canDestroy` | admin; `confirm: true` | delete package, clean packages |
| `esimPolicy.canAddPlan` | in scope; status not `END_OF_LIFE` | POST /esims/:id/plans |
| `orderPolicy.canResolve` | admin; status `needs_check` | POST /orders/:id/resolve |
| `orderPolicy.canCheck` | tenant kind; status `needs_check` or stale `pending` | POST /orders/:id/check |
| `orderPolicy.canCancelWaiting` | owner (reseller kind) or tenant kind; hold `waiting`; order `awaiting_funds` (nothing at Yesim) or `completed` with a blocked, never-used package (deleted at Yesim) | POST /orders/:id/cancel |
| `topupPolicy.canCreate` | **reseller kind only** (reseller, assistant), for their own reseller's wallet (D66) | POST /topup-requests |
| `topupPolicy.canDecide` | **tenant kind only** (admin, staff); status `pending` (409 otherwise). Never the requester's side (D66) | approve, reject |
| `topupPolicy.canCancel` | reseller kind, requester's reseller; status `pending` | cancel |
| `resellerPolicy.canSetMarkup` | **admin only** (D76); value 0–1000 %; reason optional; audit-logged with before/after; applies to usage rated from that moment | PATCH /resellers/:id/markup |
| `zonePolicy.canUseForPlans` | every network in the zone has a price in the current price list (D75) | plan activation, POST /zones |
| `resellerPlanPolicy.canEdit` | reseller kind, own reseller's plan; the base plan is active | POST/PATCH/DELETE /reseller-plans |
| `assistantPolicy.canManage` | reseller kind (`team:manage`), own assistants only. Admin/staff have view only (D65), except that **admins can disable or re-enable any assistant** (D94) | POST/PATCH/DELETE /assistants, permissions, status |
| `userPolicy.canEdit` | only an admin edits an admin. Nobody disables themselves or the last admin | PATCH /users/:id, /status |
| `userPolicy.canResetMfa` | another admin; never their own; reason required; audit-logged (D61). Only-admin lockout: platform owner via `npm run ops:reset-mfa` (logged) | POST /users/:id/mfa/reset |
| `assistantPolicy.canGrant` | requested toggles ≤ effective(reseller), no `team` (400 otherwise) | POST /assistants, PUT permissions |
| `planPolicy.canActivate` | every network in the plan's zone has a price in the current price list (D75) | PATCH /plans/:id/status |
| `invoicePolicy.canEdit` | status `draft` (409 `DOCUMENT_ISSUED` otherwise) | PATCH/DELETE /invoices/:id, issue |
| `invoicePolicy.canCredit` | admin; original issued; credits ≤ total | POST /invoices/:id/credit-note |
| `alertRulePolicy.canSetAction` | rules are set by admin/staff only (resellers have `alerts:view`, D65); `notify_and_suspend` admin only, `usage_threshold` only | POST/PATCH /alert-rules |

## 7. Output shaping (presenters)

- **Pricing visibility (D76–D80):**
  - Resellers and assistants see **their own** prices only: per network, per plan as a range plus median, and
    the hold amount. Everything is already markup- and discount-adjusted.
  - They **never** see Yesim's cost, any markup % (**including their own**, since price ÷ (1 + markup) would
    reveal the cost; A-MKUP, agreed in D81), or other resellers' prices, markups or discounts.
  - Admins see everything; staff see markups and costs read-only (with `resellers:view` /
    `profit_reports:view`).
- **Resellers and assistants never see:**
  - Yesim cost (`costPerMb`, `cost_amount`, `supplierCost`);
  - other resellers' rates or discounts;
  - tenant-level data (inventory, Yesim logs, house wallet).
- **D28:** PIN1/PUK1/PIN2/PUK2, SM-DP+ address, activation code and LPA string **are** returned to anyone with
  `esims:view` on that eSIM. They're still masked in logs and audit rows.
- Platform tokens see platform data only (D22).

## 8. Platform API for envelopes

| Method | Path | Notes |
|---|---|---|
| GET | /platform/permission-modules | the synced catalogue |
| GET | /platform/tenants/:id/features | tenant envelope |
| PUT | /platform/tenants/:id/features | `{ entries: [{ module, maxLevel }] }`; audited in `platform_audit_logs`; takes effect on the next request |
| GET | /platform/role-envelopes | all roles |
| PUT | /platform/role-envelopes/:role | `{ entries: [{ module, maxLevel }] }`; `admin`'s envelope can't drop `users`, `staff_roles` or `settings` below `manage` (so a tenant can't lock itself out) |
