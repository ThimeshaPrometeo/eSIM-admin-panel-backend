# Platform database schema

The platform (control) database (D22): one per deployment, `esim_platform`. **No business data** lives
here. Business data is in each tenant database: [schema-tenant.md](schema-tenant.md).

- **Prisma model file:** [schema-platform.prisma](schema-platform.prisma): 18 models, 15 enums. It
  passes `prisma validate` (Prisma 7.10.1). Generated DDL: 18 tables, 11 foreign keys, longest identifier 58
  characters.
- **Phase 1 path:** `prisma/platform/schema.prisma`, migrations in `prisma/platform/migrations/`, config
  `prisma/platform/prisma.config.ts`, client generated to `src/generated/platform` (`PlatformPrismaClient`).
- **Runtime MySQL user:** `esim_platform_app`, DML on `esim_platform.*` only.
- **Mapping rules** (names, ID types, money, time, referential actions, `@updatedAt`, collation) are the same
  as for tenant databases: [schema-tenant.md §1](schema-tenant.md#1-mapping-rules).
- **No foreign keys to tenant databases** (D22). Cross-database references are plain columns:
  - `login_identifiers.user_id` -> a tenant's `users.id`;
  - tenant-side grant rows -> `permission_modules.key`.

  They're kept consistent by code and repair jobs (architecture §14.4, [permissions.md](permissions.md)).

## 1. What lives here

| Area | Tables | Design |
|---|---|---|
| Tenant registry and connections | `tenants`, `tenant_databases`, `tenant_supplier_connections` | architecture §14, §6.2 |
| Platform users and authentication | `platform_users`, `platform_password_resets`, `platform_webauthn_credentials`, `platform_mfa_recovery_codes`, `auth_challenges` | architecture §14.3, §9 |
| Login directory | `login_identifiers` | architecture §14.4 |
| Permissions (D23) | `permission_modules`, `tenant_features`, `role_envelopes` | [permissions.md](permissions.md) |
| Migrations | `tenant_migration_runs`, `tenant_migration_results` | architecture §14.5 |
| Audit, jobs, meta | `platform_audit_logs`, `platform_job_runs`, `platform_job_locks`, `platform_meta` | architecture §5.6, §14.7 |

## 2. Model index

All platform models ship in Phase 1 (`platform_init`).

| Model | Table | Key relations | Notes |
|---|---|---|---|
| Tenant | tenants | parent of the rows below | registry: slug, name, **status** (provisioning, provisioning_failed, active, suspended, archived), currency, timezone, provisioning step/error, `featuresVersion` (D55) |
| TenantDatabase | tenant_databases | Tenant (1:1) | host, port, `dbName`/`dbUser` (`esim_t_<id>`), password **AES-256-GCM** (ciphertext, IV, tag, `encKeyId`), pool size override, **`schemaVersion` + `schemaStatus`** |
| TenantSupplierConnection | tenant_supplier_connections | Tenant | per-tenant Yesim connection: label, one V1 URL (D97), discovered account, reseller, sponsor and network profile (D98), sale guards, selection mode, **token AES-256-GCM encrypted** (`tokenCiphertext/Iv/Tag`, `tokenEncKeyId`), webhook secret as SHA-256 only (D44) |
| PlatformUser | platform_users | | `platform_owner` accounts (moved out of tenant 1). TOTP columns, `mfaEnrolledAt` (required, D32), `webauthnUserHandle` |
| PlatformPasswordReset | platform_password_resets | PlatformUser (cascade) | |
| PlatformWebauthnCredential / PlatformMfaRecoveryCode | platform_webauthn_credentials / platform_mfa_recovery_codes | PlatformUser (cascade) | passkeys and recovery codes for platform owners (D32) |
| **PermissionModule** | permission_modules | parent of the two below | **the catalogue** (D23): synced from code on deploy; never deleted, `isActive` instead |
| **TenantFeature** | tenant_features | Tenant, PermissionModule | **tenant envelope**: PK (tenant, module), `maxLevel` view/manage |
| **RoleEnvelope** | role_envelopes | PermissionModule | **role envelopes**: PK (role, module), `maxLevel` |
| PlatformMeta | platform_meta | | key/value: `permission_catalogue_hash`, `role_envelopes_version` (D55) |
| AuthChallenge | auth_challenges | | short-lived 2FA-step and passkey challenges (hash only); purged by housekeeping (D40) |
| LoginIdentifier | login_identifiers | Tenant? | **login directory**: (type, value) unique -> tenant + tenant-local user ID, or a platform user. Types `username`, `email`, `passkey_handle` (D32). Enforces D14 across databases |
| TenantMigrationRun / TenantMigrationResult | tenant_migration_runs / tenant_migration_results | run -> per-tenant results | the runner's report |
| PlatformAuditLog | platform_audit_logs | | BigInt ID; append-only (trigger) |
| PlatformJobRun / PlatformJobLock | platform_job_runs / platform_job_locks | | platform-wide jobs only (`directoryReconcile`, platform housekeeping) |

<a id="raw-sql"></a>

## 3. Raw SQL

### 3.1 CHECK constraints and triggers (`platform_init`)

```sql
-- platform_init (platform database)
ALTER TABLE login_identifiers ADD CONSTRAINT chk_li_principal
  CHECK ((principal_type = 'tenant_user') = (tenant_id IS NOT NULL));
ALTER TABLE login_identifiers ADD CONSTRAINT chk_li_active_has_user
  CHECK (status = 'reserved' OR user_id IS NOT NULL);
ALTER TABLE login_identifiers ADD CONSTRAINT chk_li_username_no_at
  CHECK (type = 'email' OR LOCATE('@', value) = 0);
ALTER TABLE tenant_databases ADD CONSTRAINT chk_tdb_names
  CHECK (db_user = db_name AND db_name LIKE CONCAT('%\\_t\\_', tenant_id));  -- <prefix>_t_<id>; the prefix is validated in code

-- platform_init: platform audit log is append-only
CREATE TRIGGER trg_platform_audit_no_update BEFORE UPDATE ON platform_audit_logs FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_audit_logs is append-only';
CREATE TRIGGER trg_platform_audit_no_delete BEFORE DELETE ON platform_audit_logs FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_audit_logs is append-only';
```

Creating triggers on a server with binary logging needs `log_bin_trust_function_creators=1` or the `TRIGGER` +
`SUPER` privileges. Local development uses MySQL 8.0 in Docker with the flag set (D89). **A hosted MySQL may need
`log_bin_trust_function_creators=1` or the host's equivalent; confirm when hosting is chosen (D38).**

The platform database has **no runtime raw queries**.

### 3.2 Provisioning SQL and MySQL privileges

Run only by `scripts/provision-tenant.ts` and the migration runner, using `MYSQL_PROVISIONER_URL`. The API
process drops this URL at start (D101), so a compromised API can't create, drop or re-grant databases.

```sql
CREATE DATABASE IF NOT EXISTS `esim_t_42` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS 'esim_t_42'@'<TENANT_DB_APP_HOST>' IDENTIFIED BY '<64 hex chars>';
GRANT SELECT, INSERT, UPDATE, DELETE ON `esim_t_42`.* TO 'esim_t_42'@'<TENANT_DB_APP_HOST>';
```

| MySQL account | Rights | Used by |
|---|---|---|
| `esim_platform_app` | `SELECT, INSERT, UPDATE, DELETE` on `esim_platform.*` | the API and jobs (platform client) |
| `esim_t_<id>` (one per tenant) | `SELECT, INSERT, UPDATE, DELETE` on `esim_t_<id>.*` **only** | the API and jobs (that tenant's client) |
| provisioner | `CREATE, ALTER, DROP, INDEX, REFERENCES, TRIGGER, CREATE USER` + `GRANT OPTION`, server-wide | provisioning script, both migration runners, test setup |

Why the runtime users get **DML only**: they can't drop the append-only triggers, alter tables or read
another tenant's database. `SELECT ... FOR UPDATE` needs only `SELECT` + `UPDATE`.

Database and user names can't be bound as parameters in DDL, so these statements are the **one place**
`$executeRawUnsafe` is allowed (`src/platform/provisioning/mysql-admin.ts`, a lint exception). Every
identifier is `TENANT_DB_PREFIX` (default `esim_t_`, validated as `^[a-z][a-z0-9]{0,12}_t_$`) plus the
numeric tenant ID, and is checked against `^[a-z][a-z0-9]{0,12}_t_[0-9]{1,10}$` (≤ 32 characters, MySQL's
user-name limit). The password is
64 hex characters from `crypto.randomBytes`, so it can't contain a quote. Nothing user-supplied reaches
these strings.

## 4. Model notes

**Platform registry and connections.**
- `tenants.status` is the only tenant status. `provisioning`, `provisioning_failed` and `archived` tenants are
  never served; `suspended` tenants get the generic 401 at login and on every request.
- `tenant_databases` holds the connection details. The password is AES-256-GCM encrypted with a key from env
  (the `tenant-db` key derived from `ENCRYPTION_KEY`; `encKeyId` stores the internal key version, `v1`). A key
  rotation (a new version, then re-encrypting the stored values) can be added later (D99).
- `schemaVersion` is the last tenant migration the runner applied to this tenant; `schemaStatus` is `ok`,
  `migrating` or `failed`. The app serves a tenant only if `schemaStatus = 'ok'` and `schemaVersion` is at
  least the version the running code was built for.

**Supplier connections** (`tenant_supplier_connections`, D44).
- One Yesim connection per tenant: account label, one URL (V1 only, D97), the Yesim account, reseller, sponsor and
  network profile **discovered** by `npm run tenant:supplier -- --from-env` (D98), sale guards, selection mode.
- **The Yesim token is stored here, encrypted at rest** (AES-256-GCM, the `supplier-token` key derived from `ENCRYPTION_KEY` in the
  server environment, never in the DB):
  - it's never returned by any API (responses show only `tokenSet` and `tokenUpdatedAt`) and never logged;
  - **only `YesimClient` decrypts it**, per request or job, and doesn't keep the plaintext.
- The webhook secret is ours, **generated** by `tenant:supplier` and shown once in the webhook URLs: only its
  SHA-256 is stored, and requests are compared in constant time.
- Guards combine with the global env ceilings, and the stricter wins: writes need `YESIM_ALLOW_WRITES=true`
  **and** `allowWrites`; daily limit = min(env, row, tenant setting); total cap = min(env, row).
- A Yesim account belongs to one tenant (unique key), so the per-account sale cap holds.

**Login directory** (`login_identifiers`).
- One row per username, per email and per passkey user handle, globally unique: this is what keeps D14
  true across databases.
- The account itself (hash, status, token version) is in the tenant DB or `platform_users`. The directory is
  only an index.
- Values are normalised (trimmed, lower-case). Usernames may not contain `@`, so a username can never equal
  an email.
- Identifiers are never released when a user is disabled, so a username is never reused.

**Migration bookkeeping.** Each runner pass writes one `tenant_migration_runs` row and one
`tenant_migration_results` row per tenant (`applied`, `up_to_date`, `failed`, `not_attempted`).


**Permission versions (D55).** `tenants.features_version` is bumped in the same transaction as any
`tenant_features` change, and `platform_meta.role_envelopes_version` with any `role_envelopes` change. With the
tenant-side versions (schema-tenant.md), they let the permission cache recompute at once.

**Auth challenges (D32, D40).** The 2FA step after a password and WebAuthn challenges, stored as a hash with
expiry. They're kept here because a passkey login doesn't know its tenant yet. `platformHousekeeping` deletes
used and expired rows.

**Permissions (D23).**
- `permission_modules` is written only by `npm run permissions:sync`, from `src/config/permission-catalogue.ts`.
- `tenant_features` and `role_envelopes` are edited by the platform owner (`/platform/...`).
- A missing row means `none`.
- Tenant DBs store grants by module key, without a foreign key (no cross-DB keys). Rules and the
  calculation: [permissions.md](permissions.md).

**Platform users and passkeys (D32).** Platform owners must enrol 2FA (TOTP or a passkey) before using the
platform API. A passkey's WebAuthn user handle is also registered in `login_identifiers` (type
`passkey_handle`), so passkey login can find the account without a username.

## 5. Changes

| Change | Why |
|---|---|
| Platform DB introduced (D22) | Database per tenant |
| `permission_modules`, `tenant_features`, `role_envelopes`, `platform_meta` | D23: catalogue and envelopes in the platform DB |
| `passkey_handle` login identifier; platform passkeys and recovery codes | D32 |
| `tenant_supplier_configs` (env var names) -> `tenant_supplier_connections` with the encrypted token and a webhook secret hash | D44 |
| `auth_challenges`; `tenants.features_version`, `role_envelopes_version` | D32, D40, D55 |
| `tenant_supplier_connections`: `url` replaces `base_url`/`path`/`v2_path`; discovered reseller/account/sponsor/network profile names and IDs, `discovered_at` (migration `supplier_discovery`) | D97, D98 |
