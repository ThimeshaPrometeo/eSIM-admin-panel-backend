# Endpoints (proposal for review)

Base path `/api/v1` (`app.setGlobalPrefix('api/v1', { exclude: ['health', 'webhooks/(.*)'] })`). JSON in,
JSON out. **Read [CONVENTIONS.md](CONVENTIONS.md) and [decisions.md](decisions.md) first.** Permissions and
resource policies: [permissions.md](permissions.md). Money: [billing.md](billing.md). Grouped by NestJS module, using the module folder names from BUILD_SPEC section 3
(`src/modules/<name>`); each section names the controller(s).

## Legend

**Global guards apply to every route**, in this order, unless a decorator opts out:

`ThrottlerGuard` (default limit) -> `OriginGuard` (CSRF on POST/PUT/PATCH/DELETE) -> **`JwtAuthGuard`** ->
`PrincipalKindGuard` -> **`RolesGuard` -> `PermissionsGuard`** (the BUILD_SPEC order, plus one guard).
- `JwtAuthGuard` uses Passport's `JwtStrategy`. For a tenant token it first gets **that tenant's database
  connection** from `TenantConnectionManager` (suspended tenant -> 401, schema behind -> 503
  `TENANT_MAINTENANCE`), then rejects inactive users, stale tokens and suspended resellers, and enforces
  `mustChangePassword` and (from go-live) 2FA enrolment for every account (D32, D60, D86) (D22, architecture §14.3).
- `PrincipalKindGuard`: platform tokens only on `@PlatformApi()` controllers (`tenants`), tenant tokens
  everywhere else. 403 otherwise.
- Data-level ABA (which rows) is `ScopeService` in repositories.

The **Decorators** column lists only what a route adds on top of those defaults:

| Decorator | Meaning |
|---|---|
| (defaults) | Authenticated, any role, scope applied. No extra role/permission requirement |
| `@Public()` | Skips `JwtAuthGuard`, `RolesGuard`, `PermissionsGuard` |
| `@SkipOriginCheck()` | Skips `OriginGuard` (webhooks only) |
| `@Roles('admin', ...)` | RBA: role must be one of these |
| `@RequirePermission('module', 'view' \| 'manage')` | ABA (feature level): effective permission. An array means "any of" |
| `@Throttle(name)` | Named throttler instead of the default: `login`, `password`, `forgot`, `webhook` |
| `@AllowPasswordChangeOnly()` | Reachable while `mustChangePassword` is true |
| `@AllowMfaEnrolmentOnly()` | Reachable while a 2FA-required user hasn't enrolled yet. Enforced only when `MFA_REQUIRED_ENFORCED=true` (from go-live, D60) |
| `@Idempotent()` | `IdempotencyInterceptor`: `Idempotency-Key` header required, replay / 422 / 409 rules (D13) |
| `@UseGuards(X)` | Extra route guard (`WebhookSecretGuard`, `MfaCookieGuard`) |
| `@PlatformApi()` | Controller-level: platform-database API for `platform_owner` tokens; tenant tokens get 403 |

Conventions for every route:
- **Database:** every tenant route runs on the caller's own tenant database only (D22). No route takes a tenant
  ID from the client, except the platform routes and the webhook URL (checked against that tenant's secret).
- **Scope / ownership (ABA, data level):** repositories filter with `ScopeService.where(scope)`. Admin and
  staff see the tenant; reseller and assistant see their reseller's rows. Out of scope = **404**.
- **Action policies (ABAC):** see [Resource policies](permissions.md#6-resource-policies-abac). A denial is 403 with a
  reason code, or 409 for a state conflict.
- **Validation:** every body/query is a class-validator DTO (global `ValidationPipe`, unknown fields rejected).
  `:id` params use `ParseIntPipe`.
- **Yesim:** the command the supplier sends. **W** = write, blocked unless `YESIM_ALLOW_WRITES=true`.
- **Ph:** build phase.
- **Lists** accept `page` (1-based), `pageSize` (max 100), `sort`, `order`, and return
  `{ data: [...], page, pageSize, total }`.
- **Reports** accept `from`, `to` (ISO dates, UTC, inclusive, max 400 days), `granularity=day|month|year`, and
  `unit=MB|GB|TB` where data volumes are returned (default bytes).

## Permissions and policies

- **Effective permission = tenant envelope ∩ role envelope ∩ grants**, computed per request (D23). The
  catalogue, default role envelopes and module list: [permissions.md §4](permissions.md#4-catalogue-v1-and-default-role-envelopes).
- **Resource policies (ABAC)**, checked in services after a scoped load:
  [permissions.md §6](permissions.md#6-resource-policies-abac). A denial is 403 with a reason code, or 409
  for a state conflict.
- **Presenters** shape responses by role ([permissions.md §7](permissions.md#7-output-shaping-presenters)).
  Resellers never see Yesim cost, other resellers' rates or tenant-level data. They **do** see PIN/PUK and
  manual install details for eSIMs they can view (D28).

---

## health (`HealthController`)

| Method | Path | Decorators | Notes | Ph |
|---|---|---|---|---|
| GET | /health | `@Public()` | `{status, db:'up'|'down', version, time, tenantsUnavailable}`. Pings the **platform** DB; `tenantsUnavailable` = count of active tenants that can't be served (schema behind or failed, binding check failed). No tenant names. Does **not** call Yesim | 1 |

## auth (`AuthController`): `/api/v1/auth`

| Method | Path | Decorators | Notes | Ph |
|---|---|---|---|---|
| POST | /auth/login | `@Public()` `@Throttle(login)` | `{username, password}` (username or email; **no tenant field**). Looked up in the platform login directory, then verified in the account's own DB (tenant DB or `platform_users`). Sets cookie (`kind`, `tid`). Generic 401, also for a suspended tenant. Returns `/me` payload, or `{mfaRequired:true, methods}` when 2FA is enrolled (D32). Passkey login: `/auth/passkeys/login` | 5 |
| POST | /auth/logout | `@AllowPasswordChangeOnly()` | Clears cookie | 1 |
| POST | /auth/logout-all | (defaults) | Bumps `token_version` | 1 |
| GET | /auth/me | `@AllowPasswordChangeOnly()` | User, tenant, reseller summary, **effective permissions** | 1 |
| POST | /auth/change-password | `@Throttle(password)` `@AllowPasswordChangeOnly()` | `{currentPassword, newPassword}`. Everyone, own account only. Bumps `token_version`, re-issues cookie | 1 |
| POST | /auth/forgot-password | `@Public()` `@Throttle(forgot)` | `{email}` -> always 200. Directory lookup; emails a reset link if the user exists and is active. The token is `<tenantId>.<random>` (`p.<random>` for platform users) | 1 |
| POST | /auth/reset-password | `@Public()` `@Throttle(forgot)` | `{token, newPassword}` | 1 |
| POST | /auth/mfa/verify | `@Public()` `@Throttle(login)` (the service checks the `esim_mfa` cookie) | `{code}` (TOTP or recovery code) -> session cookie | 1 |
| POST | /auth/mfa/totp/setup | `@AllowMfaEnrolmentOnly()` | Returns otpauth URL + QR. Any role (D32) | 1 |
| POST | /auth/mfa/totp/enable | `@AllowMfaEnrolmentOnly()` | `{code}` -> enables TOTP, sets `mfaEnrolledAt`, returns 10 one-time recovery codes once (D61) | 1 |
| POST | /auth/mfa/totp/disable | `@Throttle(password)` | `{password, code}`. Nobody can disable their **last** 2FA method once 2FA is enforced (409 `MFA_REQUIRED`, D86) | 1 |
| POST | /auth/mfa/recovery-codes | `@Throttle(password)` | `{password}` -> new set, old ones invalidated | 1 |
| POST | /auth/passkeys/register/options | `@AllowMfaEnrolmentOnly()` | WebAuthn registration options (`userHandle` = the user's random handle) | 5 |
| POST | /auth/passkeys/register | `@AllowMfaEnrolmentOnly()` | `{attestation, deviceName?}` -> stores the credential, registers the handle in the platform directory, sets `mfaEnrolledAt` | 5 |
| GET | /auth/passkeys | (defaults) | Own passkeys (device name, created, last used) | 5 |
| DELETE | /auth/passkeys/:id | `@Throttle(password)` | Own only. Same "last method" rule as TOTP disable | 5 |
| POST | /auth/passkeys/login/options | `@Public()` `@Throttle(login)` | Challenge for a discoverable passkey login (no username) | 5 |
| POST | /auth/passkeys/login | `@Public()` `@Throttle(login)` | `{assertion}` -> userHandle -> directory -> tenant DB -> verify -> session cookie (architecture §14.4). **Replaces password + 2FA** (D59) | 5 |
| POST | /auth/passkeys/assert | `@Public()` `@Throttle(login)` `@UseGuards(MfaCookieGuard)` | Passkey as the second step after a password | 5 |

## users (`UsersController`): `/api/v1/users` (admin & staff accounts)

| Method | Path | Decorators | Notes | Ph |
|---|---|---|---|---|
| GET | /users | `@RequirePermission('users', 'view')` | Filters: role, status, q. Tenant scope | 1 |
| POST | /users | `@RequirePermission('users', 'manage')` | Create `admin` (admin only) or `staff` (needs `staffRoleId`). Username/email reserved in the platform directory first (409 if taken anywhere). Resellers are created via /resellers, assistants via /assistants | 1 |
| GET | /users/:id | `@RequirePermission('users', 'view')` | | 1 |
| PATCH | /users/:id | `@RequirePermission('users', 'manage')` | fullName, email, phone, staffRoleId. Not username, not role. Only an admin can edit an admin. An email change goes through the directory (409 `EMAIL_TAKEN`) | 1 |
| PATCH | /users/:id/username | `@Roles('admin')` | `{username}`. **The only way to change any username** (incl. resellers/assistants). Reserve in the platform directory -> tenant update -> confirm; 409 `USERNAME_TAKEN` if used anywhere on the platform | 1 |
| PATCH | /users/:id/status | `@RequirePermission('users', 'manage')` | `{status:'active'|'disabled'}`. Bumps token_version. Can't disable yourself or the last admin | 1 |
| POST | /users/:id/password-reset | `@RequirePermission('users', 'manage')` | Sends a reset email (admin never sets or sees passwords) | 1 |
| POST | /users/:id/mfa/reset | `@Roles('admin')` | `{reason}` (required). Another admin resets a user's TOTP, passkeys and recovery codes; they must enrol again. Never on yourself. Audit-logged (D61). Only-admin lockout: `npm run ops:reset-mfa` by the platform owner, logged | 1 |

## staff-roles (`StaffRolesController`, `PermissionsController`): `/api/v1/staff-roles`, `/api/v1/permissions`

| Method | Path | Decorators | Notes | Ph |
|---|---|---|---|---|
| GET | /staff-roles | `@RequirePermission('staff_roles', 'view')` | With permission matrix | 1 |
| POST | /staff-roles | `@RequirePermission('staff_roles', 'manage')` | `{name, description, permissions:[{module,canView,canManage}]}` | 1 |
| GET | /staff-roles/:id | `@RequirePermission('staff_roles', 'view')` | | 1 |
| PATCH | /staff-roles/:id | `@RequirePermission('staff_roles', 'manage')` | name/description | 1 |
| PUT | /staff-roles/:id/permissions | `@RequirePermission('staff_roles', 'manage')` | Replaces the whole matrix (grants, tenant DB). Levels above tenant envelope ∩ staff envelope -> 400 `GRANT_ABOVE_ENVELOPE` (D23) | 1 |
| DELETE | /staff-roles/:id | `@RequirePermission('staff_roles', 'manage')` | 409 if users still have it | 1 |
| GET | /permissions/modules | (defaults) | Active catalogue modules, the caller's **effective** permissions, and (for editors) the tenant and role envelopes, so the UI can grey out what can't be granted (D23) | 1 |

## resellers (`ResellersController`, `ResellerProfileController`): `/api/v1/resellers`, `/api/v1/reseller`

| Method | Path | Decorators | Notes | Ph |
|---|---|---|---|---|
| GET | /resellers | `@RequirePermission('resellers', 'view')` | Tenant scope. Includes wallet balance from Ph 3 and **markup %** (admin/staff only) | 1 |
| POST | /resellers | `@RequirePermission('resellers', 'manage')` | Reserves username + email in the platform directory (409 if taken anywhere), then creates profile + reseller user (+ wallet from Ph 3) in one tenant transaction, then confirms. Sends a "set your password" email. Markup starts at the tenant's `default_reseller_markup_percent` (D76) | 1 |
| GET | /resellers/:id | `@RequirePermission('resellers', 'view')` | | 1 |
| PATCH | /resellers/:id | `@RequirePermission('resellers', 'manage')` | Company/contact fields | 1 |
| PATCH | /resellers/:id/markup | `@Roles('admin')` `@RequirePermission('resellers', 'manage')` | `{markupPercent, reason?}`. **Admin only** (D76). Audit-logged (before/after); applies to usage rated from this moment. Never shown to the reseller | 2 |
| PATCH | /resellers/:id/status | `@RequirePermission('resellers', 'manage')` | Suspend = the whole team loses access (token_version bump for all its users) | 1 |
| GET | /reseller/profile | `@Roles('reseller', 'assistant')` | Own profile | 1 |
| PATCH | /reseller/profile | `@Roles('reseller')` | Contact fields only | 1 |

## assistants (`AssistantsController`): `/api/v1/assistants`

One resource for both sides. Admin and staff see all assistants (module `assistants`). A reseller manages
their own team (module `team`).

| Method | Path | Decorators | Notes | Ph |
|---|---|---|---|---|
| GET | /assistants | `@RequirePermission(['assistants', 'team'], 'view')` | Admin/staff: tenant overview, read-only (D65). Reseller: own (`team`) | 1 |
| POST | /assistants | `@Roles('reseller')` `@RequirePermission('team', 'manage')` | `{username, email, fullName, permissions:[...]}`. Permissions clamped to the reseller set. Assistants get 403. Username/email reserved in the platform directory first | 1 |
| GET | /assistants/:id | `@RequirePermission(['assistants', 'team'], 'view')` | | 1 |
| PATCH | /assistants/:id | `@Roles('reseller')` `@RequirePermission('team', 'manage')` | fullName, email, phone. Own assistants only; admin/staff have view only (D65) | 1 |
| PUT | /assistants/:id/permissions | `@Roles('reseller')` `@RequirePermission('team', 'manage')` | Replaces toggles. 400 if above the reseller's effective permissions | 1 |
| PATCH | /assistants/:id/status | `@Roles('reseller', 'admin')` `@RequirePermission(['team', 'assistants'], 'view')` (resellers also need `team:manage`) | `{status}`. Resellers: own assistants. **Admins: any assistant, immediately (D94)**; the assistant's sessions end (token_version bump). Audit-logged | 1 |

## audit-log (`AuditLogController`): `/api/v1/audit-logs`

| Method | Path | Decorators | Notes | Ph |
|---|---|---|---|---|
| GET | /audit-logs | `@RequirePermission('audit_log', 'view')` | Filters: actor, entityType, entityId, action, from, to. Tenant scope | 1 |
| GET | /audit-logs/:id | `@RequirePermission('audit_log', 'view')` | Before/after JSON | 1 |

## settings (`SettingsController`): `/api/v1/settings`

| Method | Path | Decorators | Notes | Ph |
|---|---|---|---|---|
| GET | /settings | `@RequirePermission('settings', 'view')` | Known keys with defaults | 1 |
| PATCH | /settings | `@RequirePermission('settings', 'manage')` | Partial update, validated per key. Pricing keys (admin only): `default_reseller_markup_percent` (D76), `retail_markup_percent` (D79), `zone_price_spread_warning_ratio` (D74, default 3.0) | 1 |

## tenants (`TenantsController`, `MigrationRunsController`): `/api/v1/platform/*` (platform_owner only)

`@PlatformApi()` on both controllers: platform tokens only, **platform database only**. These routes never
open a tenant connection and never read tenant business data. Every change is written to
`platform_audit_logs`.

| Method | Path | Decorators | Notes | Ph |
|---|---|---|---|---|
| GET | /platform/tenants | `@Roles('platform_owner')` | Registry: slug, name, status, currency, provisioning step/error, **schemaVersion, schemaStatus**, last migration error. Never credentials | 1 |
| GET | /platform/tenants/:id | `@Roles('platform_owner')` | Same + database name and host (no user, no password) | 1 |
| PATCH | /platform/tenants/:id | `@Roles('platform_owner')` | `{name?, status?: 'active' \| 'suspended'}`. Suspending invalidates the connection cache; the tenant's users get 401 within the registry cache TTL. Name is also copied into the tenant DB's `tenant` row | 1 |
| GET | /platform/tenants/:id/supplier-connection | `@Roles('platform_owner')` | Non-secret fields + `tokenSet`, `tokenUpdatedAt`, `webhookSecretSet`. **The token is never returned** (D44) | 2 |
| PUT | /platform/tenants/:id/supplier-connection | `@Roles('platform_owner')` | Non-secret fields; optional write-only `token` (encrypted AES-256-GCM before storing, never echoed or logged) and `webhookSecret` (stored as SHA-256). Turning `allowWrites` on needs `reason`. Invalidates the tenant's cached supplier. Audited without secret values | 2 |
| GET | /platform/permission-modules | `@Roles('platform_owner')` | The synced catalogue (D23) | 1 |
| GET | /platform/tenants/:id/features | `@Roles('platform_owner')` | Tenant envelope | 1 |
| PUT | /platform/tenants/:id/features | `@Roles('platform_owner')` | `{entries: [{module, maxLevel}]}` (an object, so the body is validated; `none` removes the module). Takes effect on the next request (nothing is copied) | 1 |
| GET | /platform/role-envelopes | `@Roles('platform_owner')` | All role envelopes | 1 |
| PUT | /platform/role-envelopes/:role | `@Roles('platform_owner')` | `{entries: [{module, maxLevel}]}`. Admin can't lose `users`/`staff_roles`/`settings` manage | 1 |
| GET | /platform/migration-runs | `@Roles('platform_owner')` | Runner history | 1 |
| GET | /platform/migration-runs/:id | `@Roles('platform_owner')` | Per-tenant results (from/to version, outcome, error) | 1 |

**No create endpoint in v1.** Creating a tenant creates a MySQL database and user, which needs the provisioner
account; the API never has those rights. Tenants are created with `npm run tenant:provision`
(architecture §14.6). This replaces the earlier `POST /platform/tenants`.

## yesim-admin (`YesimAdminController`, `JobRunsController`): `/api/v1/yesim`, `/api/v1/jobs`

| Method | Path | Decorators | Yesim | Notes | Ph |
|---|---|---|---|---|---|
| GET | /yesim/connection | `@RequirePermission('yesim_connection', 'view')` | getResellerInfo, listResellerAccount | **This tenant's** Yesim connection (read-only here; set by the platform owner, D22, D44; never the token). Account label (`live-test`/`production`). Reachable? IP authorised? Our reseller ID/name, accounts + balances, configured account found, `writesEnabled` (env master switch AND tenant flag), `saleEsimSelection`, paths, **sale cap used/max**, **today's sale attempts used/limit**. Never the token. From Ph 3 it also returns the **house wallet balance, reserved and available next to the live Yesim reseller balance**, and (from Ph 4, for users with `profit_reports:view`) the **reconciliation**: live balance, implied balance, difference, `flagged` (D64) (`getResellerInfo.balance`, normalised from strings like `"8870,59"`) | 2 |
| GET | /yesim/logs | `@RequirePermission('yesim_connection', 'view')` | none | yesim_api_logs. Filters: command, outcome, from, to | 2 |
| GET | /jobs/runs | `@RequirePermission('yesim_connection', 'view')` | none | job_runs. Filters: job, status | 2 |
| POST | /jobs/:name/run | `@Roles('admin')` | per job | Runs catalogSync / inventorySync / packageSync / reconcileOrders now (usageSync takes `{from,to}`), **for the caller's tenant only**. 409 if locked | 2+ |

## plans (`PlansController`): `/api/v1/plans`

| Method | Path | Decorators | Yesim | Notes | Ph |
|---|---|---|---|---|---|
| GET | /plans | `@RequirePermission('plans', 'view')` | none | **Admin/staff** (D65): all statuses, Yesim cost and our per-MB price. Filters: status, zoneId, country, q | 2 |
| GET | /plans/catalogue | `@RequirePermission(['sell_esim', 'reseller_plans', 'plans'], 'view')` | none | **Sellable** plans for the viewer (D80): per-MB **range** (min–max) over the zone's networks + **typical (median)**, plan totals at min/median/max, and the hold amount, all in the viewer's own prices (markup and discount applied). Never Yesim cost or markups. Filters: zoneId, country, q (permissions.md §4.1) | 2 |
| GET | /plans/:id | `@RequirePermission('plans', 'view')` | none | Admin/staff | 2 |
| POST | /plans | `@Roles('admin')` | createPrepaidPackageTemplate (W) | `{name, zoneId, dataBytes|dataAmount+unit, periodDays, holdAmountOverride?, hotspotBlocked?}`. The zone must contain **only priced networks** (409 `ZONE_HAS_UNPRICED_NETWORKS` listing them; create a clean zone with `POST /zones`, D75). No prices: per-network prices come from the price list (D78). `throttlingActive:false`, `recurring:false` in v1 | 2 |
| PATCH | /plans/:id | `@Roles('admin')` | modifyPPTCore (W), only if Yesim fields change | Display fields and `holdAmountOverride` (D72; null = default) are local only | 2 |
| GET | /plans/:id/pricing-preview | `@Roles('admin', 'staff')` `@RequirePermission('plans', 'view')` | none | **Admin plan form (D74):** zone networks with Yesim €/MB (unpriced ones marked blocked); calculated hold at the default markup, the range across current resellers, and the override; **`spreadWarning`** when max/min Yesim cost > `zone_price_spread_warning_ratio`. Also `POST /plans/pricing-preview` with `{zoneId, dataBytes, holdAmountOverride?}` for a plan not yet saved | 2 |
| PATCH | /plans/:id/status | `@Roles('admin')` | none | draft/active/inactive. `active` requires every network in the zone to have a price (409 `ZONE_HAS_UNPRICED_NETWORKS`, D75) | 2 |
| GET | /plans/:id/countries | `@RequirePermission(['plans', 'sell_esim', 'reseller_plans', 'coverage'], 'view')` | none | Countries + operators of the plan's zone | 2 |
| POST | /plans/sync | `@Roles('admin')` | (catalogSync) | Shortcut for `/jobs/catalogSync/run` | 2 |

## price-lists (`PriceListsController`): `/api/v1/price-lists` (D33, D85: prices synced from Yesim's API)

| Method | Path | Decorators | Notes | Ph |
|---|---|---|---|---|
| POST | /price-lists/sync | `@Roles('admin')` `@RequirePermission('price_lists', 'manage')` | No body. Runs `priceListSync` now (`listResellerTariff` -> `listTariffRule`, read-only). Changed prices -> next version, automatically; admins alerted with the differences (`price_list_changed`; affected plans `zone_unpriced_networks`). Applies to usage rated from now; holds aren't resized. Audited (A-PSYNC) | 2 |
| GET | /price-lists/syncs | `@RequirePermission('price_lists', 'manage')` | Sync history: status `applied`/`unchanged`/`failed`, differences, errors | 2 |
| GET | /price-lists/syncs/:id | `@RequirePermission('price_lists', 'manage')` | Raw rules, matched networks, **networks with a blank data price** (blocked), **active plans whose zone contains blocked networks** (D75) | 2 |
| GET | /price-lists/current | `@RequirePermission('price_lists', 'view')` | `?format=json|csv|xlsx|pdf`. Reseller/assistant: **their own** price per network and per plan (range + median), markup and discount applied (D78, D80). Admin: Yesim cost, or `?resellerId=` to see one reseller's prices, or `?retail=true` | 2 |
| GET | /price-lists/versions | `@RequirePermission('price_lists', 'manage')` | Version history | 2 |

## reseller-plans (`ResellerPlansController`): `/api/v1/reseller-plans`

| Method | Path | Decorators | Notes | Ph |
|---|---|---|---|---|
| GET | /reseller-plans | `@RequirePermission('reseller_plans', 'view')` | Scope: tenant (admin/staff see all, read-only) / own (D65) | 2 |
| POST | /reseller-plans | `@Roles('reseller', 'assistant')` `@RequirePermission('reseller_plans', 'manage')` | `{planId, name, description, sellingPrice}`. Base plan must be active. `sellingPrice` is informational (D48) | 2 |
| GET | /reseller-plans/:id | `@RequirePermission('reseller_plans', 'view')` | | 2 |
| PATCH | /reseller-plans/:id | `@Roles('reseller', 'assistant')` `@RequirePermission('reseller_plans', 'manage')` | | 2 |
| DELETE | /reseller-plans/:id | `@Roles('reseller', 'assistant')` `@RequirePermission('reseller_plans', 'manage')` | Soft: status=inactive | 2 |

## discounts (`DiscountsController`, `PricingController`): `/api/v1/discounts`, `/api/v1/pricing`

| Method | Path | Decorators | Notes | Ph |
|---|---|---|---|---|
| GET | /discounts | `@RequirePermission('discounts', 'view')` | Admin: all. Reseller: own (read-only) | 2 |
| POST | /discounts | `@Roles('admin')` `@RequirePermission('discounts', 'manage')` | `{resellerId, planId?, percent, validFrom?, validTo?}`. 409 on a duplicate (reseller, plan) | 2 |
| PATCH | /discounts/:id | `@Roles('admin')` `@RequirePermission('discounts', 'manage')` | | 2 |
| DELETE | /discounts/:id | `@Roles('admin')` `@RequirePermission('discounts', 'manage')` | Soft: status=inactive | 2 |
| GET | /pricing/preview | `@RequirePermission(['plans', 'sell_esim', 'reseller_plans'], 'view')` | `?planId&resellerId` -> per-MB price (after the reseller's discount %, D49) and the plan's hold amount. Resellers: own only | 2 |

## coverage (`CoverageController`): `/api/v1/coverage` (from synced tables, never live)

| Method | Path | Decorators | Notes | Ph |
|---|---|---|---|---|
| GET | /coverage/countries | `@RequirePermission('coverage', 'view')` | Flat, filterable list (D30): `?q=&zoneId=&planId=&hasPlans=` -> `[{iso2, name, planCount}]`, sorted by name. No continent grouping | 2 |
| GET | /coverage/countries/:iso2 | `@RequirePermission('coverage', 'view')` | Operators, zones containing it, plans available there (shaped by role) | 2 |
| GET | /coverage/zones | `@RequirePermission('coverage', 'view')` | Admin/staff also get `createdByUs` and an `unpricedNetworks` count | 2 |
| GET | /coverage/zones/:id | `@RequirePermission('coverage', 'view')` | Countries + operators | 2 |
| POST | /zones | `@Roles('admin')` `@RequirePermission('plans', 'manage')` | createLocationZone (W) | `{name, operatorIds}`: **unpriced networks are dropped** and listed in the response; the rest's TADIGs go to `createLocationZone` (D75). Yesim `10001` (unknown TADIG) -> 400 with the list; `10002` (same operator set exists) -> 409 with the existing zone to reuse. Stored with `createdByUs = true` | 2 |
| GET | /zones/:id/networks | `@Roles('admin', 'staff')` `@RequirePermission('plans', 'view')` | none | The zone's networks with Yesim €/MB, priced/unpriced (blocked) | 2 |

## customers (`CustomersController`): `/api/v1/customers`

| Method | Path | Decorators | Notes | Ph |
|---|---|---|---|---|
| GET | /customers | `@RequirePermission('customers', 'view')` | Scope: tenant / own. `?q=` | 3 |
| POST | /customers | `@RequirePermission('customers', 'manage')` | Reseller-created -> `reseller_id` = own. Admin-created -> direct (or `resellerId` given) | 3 |
| GET | /customers/:id | `@RequirePermission('customers', 'view')` | With eSIM list | 3 |
| PATCH | /customers/:id | `@RequirePermission('customers', 'manage')` | | 3 |
| DELETE | /customers/:id | `@RequirePermission('customers', 'manage')` | Soft: archived | 3 |

## wallets (`WalletsController`, `TransactionsController`): `/api/v1/wallets`, `/api/v1/transactions`

| Method | Path | Decorators | Notes | Ph |
|---|---|---|---|---|
| GET | /wallets | `@RequirePermission('wallets', 'view')` | Admin: all incl. house wallet. Reseller: own | 3 |
| GET | /wallets/:id | `@RequirePermission('wallets', 'view')` | balance, **reserved**, **available**, **outstanding** (D47), waiting plans count (D24) | 3 |
| GET | /wallets/:id/holds | `@RequirePermission('wallets', 'view')` | Holds: `?status=waiting|active|settled|released|cancelled`. Waiting ones in queue order (oldest first) | 3 |
| POST | /wallets/:id/adjustments | `@Roles('admin')` `@RequirePermission('wallets', 'manage')` | `{type: 'adjustment'|'deposit', amount, description}`. `deposit` = admin credit to the house wallet (manual, audit-logged, D51). Description required. **No wallet can go below its reserved amount (so never negative), the house wallet included** (409 `INSUFFICIENT_AVAILABLE`). A credit runs the funding queue | 3 |
| GET | /transactions | `@RequirePermission('transactions', 'view')` | Ledger entries. Filters: walletId, resellerId (admin), type, from, to | 3 |
| GET | /transactions/export.csv | `@RequirePermission('transactions', 'view')` | Same filters, streamed CSV | 4 |

## topup-requests (`TopupRequestsController`): `/api/v1/topup-requests`

| Method | Path | Decorators | Notes | Ph |
|---|---|---|---|---|
| GET | /topup-requests | `@RequirePermission('topup_requests', 'view')` | Scope: tenant / own. `?status=` | 3 |
| POST | /topup-requests | `@Roles('reseller', 'assistant')` `@RequirePermission('topup_requests', 'manage')` | `{amount, paymentReference?, note?}` | 3 |
| GET | /topup-requests/:id | `@RequirePermission('topup_requests', 'view')` | | 3 |
| POST | /topup-requests/:id/approve | `@Roles('admin', 'staff')` `@RequirePermission('topup_requests', 'manage')` | **Wallet** top-up (D26). One transaction: ledger credit, **outstanding amount recovered first** (D47), funding queue for that wallet (oldest first, skip ahead; D50), receipt from Ph 5. Unblock calls follow after commit. 409 if not pending | 3 |
| POST | /topup-requests/:id/reject | `@Roles('admin', 'staff')` `@RequirePermission('topup_requests', 'manage')` | `{decisionNote}` | 3 |
| POST | /topup-requests/:id/cancel | `@Roles('reseller', 'assistant')` `@RequirePermission('topup_requests', 'manage')` | Own and pending only | 3 |

## orders (`OrdersController`): `/api/v1/orders`

| Method | Path | Decorators | Yesim | Notes | Ph |
|---|---|---|---|---|---|
| POST | /orders/esim | `@RequirePermission('sell_esim', 'manage')` `@Idempotent()` (header required; 422 reused with different body, 409 in progress, replay returns original) | affectPackageToSubscriber (W): `account` mode `{packageTemplateId, accountForSubs, <activation>}`, `pool` mode `{packageTemplateId, subscriber:{subscriberId}, <activation>}`; then modifySubscriberPrepaidPackageStatus (W) if waiting | `{planId \| resellerPlanId, customerId?, activation: {mode: 'now'\|'first_use'\|'date', start?}, retailAmount?}` (`retailAmount`: direct sales only, what the customer paid outside the platform, D52). Admin/staff = direct sale (house wallet). Reseller/assistant = reseller wallet. **Places a hold** (billing §5): `funding: 'active'`, or `'waiting'` when not enough is available. Then **only `first_use` is allowed** and the plan is blocked at once (D46). 201 completed (iccid, activationCode, smdpServer, lpa, qrDataUrl, funding) / 202 needs_check / 409 `ZONE_HAS_UNPRICED_NETWORKS`, POOL_EMPTY, `ACTIVATION_REQUIRES_FUNDS` or `OUTSTANDING_BALANCE` (D47) / 429 daily limit / 502 failed (hold released) / 503 writes disabled or `SALE_CAP_REACHED` (nothing held) | 3 |
| GET | /orders | `@RequirePermission(['sell_esim', 'transactions'], 'view')` | none | Filters: status (incl. `awaiting_funds`, `cancelled`), type (`new_esim` \| `add_plan`), funding (`active` \| `waiting`), resellerId (admin), from, to | 3 |
| GET | /orders/:id | `@RequirePermission(['sell_esim', 'transactions'], 'view')` | none | | 3 |
| POST | /orders/:id/check | `@Roles('admin', 'staff')` `@RequirePermission('esims', 'manage')` | listSubscriberPrepaidPackages, getSingleSubscriber, listSubscriber {accountId} (account-mode auto-match) | Runs reconcile for one order now. Returns the outcome or the candidate ICCIDs found | 3 |
| POST | /orders/:id/resolve | `@Roles('admin')` | getSingleSubscriber + V2 packages (verification reads) | `{outcome:'completed', iccid}` (409 unless Yesim confirms the eSIM got this template in the window and it isn't ours yet) or `{outcome:'failed', note}` (-> **hold released**; for subscriber-known orders only if Yesim shows no matching package). Only for `needs_check` | 3 |
| POST | /orders/:id/cancel | `@RequirePermission('sell_esim', 'manage')` | deleteSubscriberPackage (W), blocked new eSIM only | Only a **waiting** plan: `awaiting_funds` add plan (nothing at Yesim) or a blocked, never-used new-eSIM plan (deleted at Yesim). Order and hold `cancelled`. Owner or tenant kind. Also done automatically after `WAITING_PLAN_CANCEL_DAYS` (D53) | 3 |

## esims (`EsimsController`): `/api/v1/esims`

| Method | Path | Decorators | Yesim | Notes | Ph |
|---|---|---|---|---|---|
| GET | /esims | `@RequirePermission('esims', 'view')` | none | Filters: status, installStatus, resellerId (admin), customerId, planId, q (ICCID/name), soldFrom/To | 3 |
| GET | /esims/:id | `@RequirePermission('esims', 'view')` | none (`?refresh=true` -> getSingleSubscriber + listSubscriberPrepaidPackages, updates mirror) | eSIM + plans (packages with their hold state) + owner + customer + **manual install details** (SM-DP+ address, activation code, LPA; D28) | 3 |
| GET | /esims/:id/credentials | `@RequirePermission('esims', 'view')` | getSingleSubscriber (read) | **PIN1/PUK1/PIN2/PUK2** read live, **never stored**, for anyone who can view the eSIM, incl. resellers and assistants (D28, D56). **Every view audit-logged** (without the values). `Cache-Control: no-store` | 3 |
| POST | /esims/:id/plans | `@RequirePermission('sell_esim', 'manage')` `@Idempotent()` | affectPackageToSubscriber `{packageTemplateId, subscriber:{subscriberId}, <activation>}` (W), **only when funded** | **Add plan** (D26): `{planId \| resellerPlanId, activation}`. eSIM in scope, not END_OF_LIFE. Funded: as `POST /orders/esim` (any activation option). **Not enough available: 202 `awaiting_funds`, nothing is created at Yesim**; the funding queue creates it when funded (D46). 409 `OUTSTANDING_BALANCE` (D47). No sale cap | 3 |
| GET | /esims/:id/qr | `@RequirePermission('esims', 'view')` | none | `?format=png|dataurl`. Built from the stored LPA string | 3 |
| GET | /esims/:id/provider-status | `@RequirePermission('esims', 'view')` | getSimProviderStatus(**yesim_esim_id**) | Install history. Updates install_status | 3 |
| PATCH | /esims/:id/customer | `@RequirePermission('esims', 'manage')` | none | `{customerId \| null}`. Customer must be in the same scope | 3 |
| POST | /esims/:id/suspend | `@RequirePermission('esims', 'manage')` | modifySubscriberStatus SUSPENDED (W) | `{reason?}`. Admin/staff: any eSIM in tenant. Reseller/assistant: own only. Records `suspendedBy` | 3 |
| POST | /esims/:id/reactivate | `@RequirePermission('esims', 'manage')` | modifySubscriberStatus ACTIVE (W) | `{reason?}`. Same scope as suspend. Reseller/assistant: **only their own suspensions** (`suspendedBy = 'reseller'`); admin and alert-rule suspensions are lifted only by admin/staff (D57) | 3 |
| PATCH | /esims/:id/status | `@Roles('admin')` `@RequirePermission('esims', 'manage')` | modifySubscriberStatus (W) | `{status: ACTIVE\|INACTIVE\|DISCONNECTED\|SUSPENDED\|END_OF_LIFE, reason, confirmation?}` (D29). `END_OF_LIFE` needs a **typed confirmation**: `confirmation` must equal the eSIM's ICCID (D58), and it ends the eSIM's plans (holds settled). **From END_OF_LIFE: 409 `END_OF_LIFE_FINAL`**: only Yesim can re-enable it | 3 |
| POST | /esims/:id/clean-packages | `@Roles('admin')` | cleanSubscriberAllPackages (W) | `{confirm:true, reason}` | 3 |
| POST | /esims/:id/packages/:packageId/extend | `@Roles('admin', 'staff')` `@RequirePermission('esims', 'manage')` | modifySubscriberPrepaidPackageExpDate (W) | `{reason, newExpirationDate}` or `{reason, newValidityDays}`. Reason required, stored in audit | 3 |
| POST | /esims/:id/packages/:packageId/limits | `@Roles('admin', 'staff')` `@RequirePermission('esims', 'manage')` | modifySubscriberPrepaidPackageLimits (W) | `{reason, dataBytes}` (new total) or `{reason, addBytes}`. We read the current limit first and send all 5 fields (others null). An increase grows the hold first (409 `INSUFFICIENT_FUNDS` if not available); a decrease releases the difference (billing §16) | 3 |
| POST | /esims/:id/packages/:packageId/block | `@Roles('admin', 'staff')` `@RequirePermission('esims', 'manage')` | modifySubscriberPrepaidPackageStatus active=false (W) | `{reason}` required. Sets `admin_blocked` (the funding enforcer won't unblock it) | 3 |
| POST | /esims/:id/packages/:packageId/unblock | `@Roles('admin', 'staff')` `@RequirePermission('esims', 'manage')` | modifySubscriberPrepaidPackageStatus active=true (W) | `{reason}` required. Clears `admin_blocked`; stays blocked if the plan is still waiting for funds | 3 |
| DELETE | /esims/:id/packages/:packageId | `@Roles('admin')` | deleteSubscriberPackage (W) | Body `{confirm:true, reason}`. Ends the plan (hold settled) | 3 |
| GET | /esims/:id/usage | `@RequirePermission('usage', 'view')` | none | Per-eSIM history: from, to, granularity, unit | 4 |

Reseller and assistant calls on these routes only reach their own eSIMs (scope, 404 otherwise). Their write
actions are suspend/reactivate, assigning a customer and **adding a plan** (`POST /esims/:id/plans`, D26).
Package actions and status changes beyond suspend/reactivate return 403 for them (D3, D29).

## inventory (`InventoryController`): `/api/v1/inventory` (tenant only; not in the reseller set; includes the eSIM pool)

| Method | Path | Decorators | Yesim | Notes | Ph |
|---|---|---|---|---|---|
| GET | /inventory | `@RequirePermission('inventory', 'view')` | none | Latest snapshot per account/sponsor + low-stock flag | 3 |
| GET | /inventory/history | `@RequirePermission('inventory', 'view')` | none | from, to, granularity | 3 |
| POST | /inventory/sync | `@RequirePermission('inventory', 'manage')` | esimStatusPerAccount | Runs inventorySync now | 3 |
| GET | /inventory/pool | `@RequirePermission('inventory', 'view')` | none | Pool mode: counts by status + quarantined list. In account mode returns `{mode:'account'}` | 3 |
| POST | /inventory/pool/sync | `@RequirePermission('inventory', 'manage')` | listSubscriber {accountId} | Runs poolSync now (pool mode only, else 409) | 3 |
| POST | /inventory/pool/:id/release | `@Roles('admin')` | getSingleSubscriber (verify still FREE) | `{reason}`: quarantined -> available | 3 |

## usage (`UsageController`) + dashboard (`DashboardController`): DB only, never live Yesim

| Method | Path | Decorators | Notes | Ph |
|---|---|---|---|---|
| GET | /usage/daily | `@RequirePermission('usage', 'view')` | from, to, unit, resellerId (admin), esimId | 4 |
| GET | /usage/by-country | `@RequirePermission('usage', 'view')` | from, to, unit | 4 |
| GET | /usage/export | `@RequirePermission('usage', 'view')` | `?format=csv|pdf` (D31) + the same filters. Per eSIM per day rows; the PDF adds totals and the filter summary (`pdfkit`), streamed | 4 |
| GET | /usage/charges | `@RequirePermission('usage', 'view')` | Usage charges per plan per day with **per-network lines** (bytes, price, amount), status accruing (**`estimated: true`**, D82) / rated / posted; `finalisedAtZoneMax`. Reseller: own prices only. Admin also sees Yesim cost, markup and discount per line | 4 |
| POST | /usage/charges/:id/reprice | `@Roles('admin')` `@RequirePermission('profit_reports', 'manage')` | `{note}`. Only for a day finalised at the zone maximum whose per-network report has since arrived (D83). Re-prices with the prices recorded on the original lines; the difference is one `usage_reprice` ledger row if already posted (A-REPRICE). Audited | 4 |
| GET | /usage/unpriced | `@Roles('admin', 'staff')` `@RequirePermission('profit_reports', 'view')` | Usage lines on networks **without a price** (D75): eSIM, reseller, network, day, bytes, status `unpriced`/`resolved`/`waived` | 4 |
| POST | /usage/unpriced/:lineId/resolve | `@Roles('admin')` `@RequirePermission('profit_reports', 'manage')` | `{action: 'price', costPerMb, note}` (priced with the buyer's markup/discount; charged as an extra `usage_charge` ledger row referencing the line) or `{action: 'waive', note}`. Never charged 0 silently. Audited | 4 |
| GET | /dashboard/usage/daily | `@RequirePermission('dashboard', 'view')` | | 4 |
| GET | /dashboard/usage/monthly | `@RequirePermission('dashboard', 'view')` | | 4 |
| GET | /dashboard/esims/status | `@RequirePermission('dashboard', 'view')` | active / suspended / expired / pending activation / in stock (tenant only) | 4 |
| GET | /dashboard/plans/sold | `@RequirePermission('dashboard', 'view')` | count + amount per plan | 4 |
| GET | /dashboard/transactions | `@RequirePermission('dashboard', 'view')` | ledger totals per period per type | 4 |
| GET | /dashboard/esims/top | `@RequirePermission('dashboard', 'view')` | top 10 by data, `?limit<=10` | 4 |
| GET | /dashboard/usage/by-country | `@RequirePermission('dashboard', 'view')` | | 4 |
| GET | /dashboard/revenue | `@RequirePermission('profit_reports', 'view')` | The revenue/profit chart (D65): reseller charges, Yesim cost, profit per period. Same data as `/reports/profit` | 4 |
| GET | /dashboard/wallets | `@RequirePermission('dashboard', 'view')` | balance, reserved, available, waiting plans (count + amount). Reseller: own | 3 |
| GET | /dashboard/house-wallet | `@Roles('admin')` | balance, reserved, available, low-balance threshold, `belowThreshold`, currency (DB only, the live Yesim balance is on /yesim/connection) | 3 |

## webhooks (`YesimWebhooksController`): Yesim -> us

| Method | Path | Decorators | Notes | Ph |
|---|---|---|---|---|
| POST | /webhooks/yesim/:tenantId/:secret/usage | `@Public()` `@SkipOriginCheck()` `@UseGuards(WebhookSecretGuard)` `@Throttle(webhook)` (high limit, D39; optional Yesim IP allow-list, D62) | Guard: tenant active + secret matches **that tenant's** webhook secret, then acquires that tenant's connection. Store raw -> dedupe -> update esim_packages (used, threshold) -> meter that eSIM now (billing §8) -> alert rules. Reply `{"result":{"code":0,"msg":"OK"}}` | 4 |
| POST | /webhooks/yesim/:tenantId/:secret/esim-status | same as above | Store raw -> dedupe -> update esims.install_status/eid. Same reply | 4 |

An unknown or inactive tenant, or a wrong secret, gets a 404 (no hint the route exists). Each tenant gives
Yesim its own URL. A processing error is stored on the event and answered
with `{"result":{"code":1,"msg":"<short reason>"}}`.

## reports (`ReportsController`, in the dashboard module): `/api/v1/reports` (admin only, D64)

Finance pages. All take `from`, `to`, `granularity=day|month|year`; DB only except the live balance read.
Design: [billing.md §18](billing.md#18-yesim-cost-tracking-and-reconciliation).

| Method | Path | Decorators | Yesim | Notes | Ph |
|---|---|---|---|---|---|
| GET | /reports/yesim-cost | `@RequirePermission('profit_reports', 'view')` | none | Yesim cost per period, `?by=esim\|reseller\|country\|network` (exact from the per-network usage lines; provisional days marked), `?resellerId=&esimId=` | 4 |
| GET | /reports/profit | `@RequirePermission('profit_reports', 'view')` | none | Per period, `?by=reseller\|esim\|network`: reseller charges, Yesim cost, **profit = reseller charges − Yesim cost**. House-wallet cost and recorded direct `retail_amount` shown separately | 4 |
| GET | /reports/yesim-cost/export | `@RequirePermission('profit_reports', 'view')` | none | `?format=csv\|pdf`, same filters | 4 |
| GET | /reports/yesim-reconciliation | `@RequirePermission('profit_reports', 'view')` | getResellerInfo (read) | Live balance, implied balance, **difference (highlighted above `yesim_reconciliation_tolerance`)**, the entries used, and the daily snapshot history. Stores a snapshot | 4 |
| GET | /reports/yesim-reconciliation/entries | `@RequirePermission('profit_reports', 'view')` | none | Opening, payments, corrections | 4 |
| POST | /reports/yesim-reconciliation/entries | `@Roles('admin')` `@RequirePermission('profit_reports', 'manage')` | none | `{type: 'opening'\|'payment'\|'correction', amount, occurredAt, reference?, note?}`. One `opening` per Yesim account; corrections need `note`. Entries are never edited (add a correction instead). Audited | 4 |

## alerts (`AlertsController`, `AlertRulesController`): `/api/v1/alerts`, `/api/v1/alert-rules`

| Method | Path | Decorators | Notes | Ph |
|---|---|---|---|---|
| GET | /alerts | `@RequirePermission('alerts', 'view')` | Scope: tenant / own. `?status=&type=` | 3 |
| PATCH | /alerts/:id | `@RequirePermission('alerts', 'manage')` | `{status:'acknowledged'|'resolved'}`. Admin/staff (resellers and assistants have `alerts:view` only, D65) | 3 |
| GET | /alert-rules | `@RequirePermission('alerts', 'view')` | | 5 |
| POST | /alert-rules | `@Roles('admin', 'staff')` `@RequirePermission('alerts', 'manage')` | Only admins/staff set rules (D65); a rule may target one reseller. `notify_and_suspend` = admin only | 5 |
| PATCH | /alert-rules/:id | `@Roles('admin', 'staff')` `@RequirePermission('alerts', 'manage')` | | 5 |
| DELETE | /alert-rules/:id | `@Roles('admin', 'staff')` `@RequirePermission('alerts', 'manage')` | Soft | 5 |

## invoices (`InvoicesController`): `/api/v1/invoices`

One resource for all document types (`docType`: `invoice`, `receipt`, `statement`, `credit_note`), per D12.
Numbers are assigned only at issue, gap-free per tenant, type and year. Issued documents are immutable.

| Method | Path | Decorators | Notes | Ph |
|---|---|---|---|---|
| GET | /invoices | `@RequirePermission('invoices', 'view')` | Scope: tenant / own. `?docType=&status=&from=&to=` | 5 |
| POST | /invoices | `@Roles('admin', 'staff')` `@RequirePermission('invoices', 'manage')` | Creates a **draft**: `{docType:'invoice', resellerId, periodStart, periodEnd}` (usage invoice from posted per-MB usage charges, D88), `{docType:'statement', walletId, periodStart, periodEnd}`, or `{docType:'receipt', topupRequestId}` (approved wallet top-up without a receipt). Direct-customer invoices await the accountant (D52) | 5 |
| GET | /invoices/:id | `@RequirePermission('invoices', 'view')` | Includes linked credit notes / the original | 5 |
| PATCH | /invoices/:id | `@RequirePermission('invoices', 'manage')` | Drafts only (notes, bill-to fields). 409 `DOCUMENT_ISSUED` once issued | 5 |
| DELETE | /invoices/:id | `@RequirePermission('invoices', 'manage')` | Drafts only. Issued documents can't be deleted | 5 |
| POST | /invoices/:id/issue | `@RequirePermission('invoices', 'manage')` | One transaction: next number from `document_sequences`, totals, PDF render + hash, `status='issued'` | 5 |
| POST | /invoices/:id/credit-note | `@Roles('admin')` | `{reason, items?}` (default: full amount). Creates and **issues** a `credit_note` referencing `:id`. 409 if credit notes would exceed the original's total | 5 |
| GET | /invoices/:id/pdf | `@RequirePermission('invoices', 'view')` | Serves the PDF stored at issue (drafts: rendered on the fly, watermarked DRAFT) | 5 |
| POST | /invoices/:id/send | `@RequirePermission('invoices', 'manage')` | Emails the stored PDF. Issued only | 5 |

From Phase 5, `POST /topup-requests/:id/approve` also issues the **receipt** in the same transaction as the
ledger credit. An approval therefore never exists without its receipt, and the receipt number is never
skipped.

## notifications (`NotificationsController`): `/api/v1/notifications` (own only)

| Method | Path | Decorators | Notes | Ph |
|---|---|---|---|---|
| GET | /notifications | (defaults) | `?unread=true` | 5 |
| POST | /notifications/:id/read | (defaults) | | 5 |
| POST | /notifications/read-all | (defaults) | | 5 |

---

## Yesim commands used in v1 (and where)

| Command | Used by |
|---|---|
| getResellerInfo, listResellerAccount | GET /yesim/connection (incl. live balance), reconciliation (`/reports/yesim-reconciliation`, `supplierBalanceSnapshot` job) |
| listPrepaidPackageTemplate | catalogSync |
| listDetailedLocationZone | catalogSync |
| listLocationZoneElement | catalogSync fallback for a single zone |
| createPrepaidPackageTemplate (W) | POST /plans |
| createLocationZone (W) | POST /zones (only priced networks' TADIGs, D75) |
| modifyPPTCore (W) | PATCH /plans/:id |
| affectPackageToSubscriber (W) | POST /orders/esim (accountForSubs or pool subscriber), POST /esims/:id/plans (add plan); activation option (D27) |
| listSubscriber {accountId} | poolSync, account-mode auto-match reconcile |
| getSingleSubscriber | GET /esims/:id?refresh, GET /esims/:id/credentials (PIN/PUK, D28), reconcile/resolve, pool release |
| listSubscriberPrepaidPackages (V1, D97) | usageMeter (every 15 min), packageSync, reconcile, eSIM refresh |
| getSimProviderStatus | GET /esims/:id/provider-status |
| modifySubscriberStatus (W) | suspend / reactivate / PATCH status (admin, D29), auto-suspend rule |
| modifySubscriberPrepaidPackageExpDate (W) | extend |
| modifySubscriberPrepaidPackageLimits (W) | limits |
| modifySubscriberPrepaidPackageStatus (W) | block / unblock (admin), **PackageStateEnforcer** (waiting plans blocked, funded plans unblocked; D24) |
| deleteSubscriberPackage (W) | DELETE package, cancel a waiting plan |
| cleanSubscriberAllPackages (W) | clean-packages |
| esimStatusPerAccount | inventorySync |
| subscriberUsageOverPeriod | usageSync (daily per-country and per-network usage; feeds usageRating, D78) |

Not used in v1 (wired into the client's read/write lists so they're classified, no endpoints):
moveSubscriberRangeToAccount (V2 only; resellers don't exist in Yesim, so there's nothing to move; D97),
modifyAccountBalance (our wallets are ours, not Yesim balances), everything marked
LATER / IGNORE in the guide.
