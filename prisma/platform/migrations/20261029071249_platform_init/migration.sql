-- CreateTable
CREATE TABLE `tenants` (
    `id` INTEGER UNSIGNED NOT NULL AUTO_INCREMENT,
    `slug` VARCHAR(60) NOT NULL,
    `name` VARCHAR(150) NOT NULL,
    `status` ENUM('provisioning', 'provisioning_failed', 'active', 'suspended', 'archived') NOT NULL DEFAULT 'provisioning',
    `currency` CHAR(3) NOT NULL DEFAULT 'EUR',
    `timezone` VARCHAR(40) NOT NULL DEFAULT 'UTC',
    `provisioning_step` VARCHAR(40) NULL,
    `provisioning_error` VARCHAR(1000) NULL,
    `activated_at` DATETIME(3) NULL,
    `features_version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `tenants_slug_key`(`slug`),
    INDEX `tenants_status_idx`(`status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `tenant_databases` (
    `tenant_id` INTEGER UNSIGNED NOT NULL,
    `host` VARCHAR(255) NOT NULL,
    `port` SMALLINT UNSIGNED NOT NULL DEFAULT 3306,
    `db_name` VARCHAR(32) NOT NULL,
    `db_user` VARCHAR(32) NOT NULL,
    `password_ciphertext` VARBINARY(255) NOT NULL,
    `password_iv` BINARY(12) NOT NULL,
    `password_tag` BINARY(16) NOT NULL,
    `enc_key_id` VARCHAR(20) NOT NULL,
    `pool_size` TINYINT UNSIGNED NULL,
    `schema_version` VARCHAR(255) NULL,
    `schema_status` ENUM('ok', 'migrating', 'failed') NOT NULL DEFAULT 'ok',
    `last_migrated_at` DATETIME(3) NULL,
    `last_migration_error` VARCHAR(2000) NULL,
    `credentials_rotated_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `tenant_databases_db_name_key`(`db_name`),
    UNIQUE INDEX `tenant_databases_db_user_key`(`db_user`),
    PRIMARY KEY (`tenant_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `tenant_supplier_connections` (
    `id` INTEGER UNSIGNED NOT NULL AUTO_INCREMENT,
    `tenant_id` INTEGER UNSIGNED NOT NULL,
    `supplier` ENUM('yesim') NOT NULL DEFAULT 'yesim',
    `account_label` VARCHAR(20) NOT NULL,
    `base_url` VARCHAR(255) NOT NULL,
    `path` VARCHAR(120) NOT NULL,
    `v2_path` VARCHAR(120) NULL,
    `yesim_account_id` INTEGER UNSIGNED NOT NULL,
    `yesim_reseller_id` INTEGER UNSIGNED NOT NULL,
    `token_ciphertext` VARBINARY(512) NOT NULL,
    `token_iv` BINARY(12) NOT NULL,
    `token_tag` BINARY(16) NOT NULL,
    `token_enc_key_id` VARCHAR(20) NOT NULL,
    `token_updated_at` DATETIME(3) NOT NULL,
    `webhook_secret_hash` CHAR(64) NULL,
    `allow_writes` BOOLEAN NOT NULL DEFAULT false,
    `daily_sale_limit` INTEGER UNSIGNED NULL,
    `max_total_sales` INTEGER UNSIGNED NULL,
    `sale_esim_selection` ENUM('account', 'pool') NOT NULL DEFAULT 'account',
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `updated_by_user_id` INTEGER UNSIGNED NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `tenant_supplier_connections_tenant_id_supplier_key`(`tenant_id`, `supplier`),
    UNIQUE INDEX `tenant_supplier_connections_supplier_yesim_account_id_key`(`supplier`, `yesim_account_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `platform_users` (
    `id` INTEGER UNSIGNED NOT NULL AUTO_INCREMENT,
    `username` VARCHAR(60) NOT NULL,
    `email` VARCHAR(190) NOT NULL,
    `password_hash` VARCHAR(100) NOT NULL,
    `full_name` VARCHAR(150) NULL,
    `status` ENUM('active', 'disabled') NOT NULL DEFAULT 'active',
    `token_version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `must_change_password` BOOLEAN NOT NULL DEFAULT true,
    `last_login_at` DATETIME(3) NULL,
    `failed_login_count` SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    `locked_until` DATETIME(3) NULL,
    `two_factor_enabled` BOOLEAN NOT NULL DEFAULT false,
    `two_factor_secret` VARBINARY(255) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `mfa_enrolled_at` DATETIME(3) NULL,
    `webauthn_user_handle` VARBINARY(64) NULL,

    UNIQUE INDEX `platform_users_username_key`(`username`),
    UNIQUE INDEX `platform_users_email_key`(`email`),
    UNIQUE INDEX `platform_users_webauthn_user_handle_key`(`webauthn_user_handle`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `platform_password_resets` (
    `id` INTEGER UNSIGNED NOT NULL AUTO_INCREMENT,
    `platform_user_id` INTEGER UNSIGNED NOT NULL,
    `token_hash` CHAR(64) NOT NULL,
    `expires_at` DATETIME(3) NOT NULL,
    `used_at` DATETIME(3) NULL,
    `requested_ip` VARCHAR(45) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `platform_password_resets_token_hash_key`(`token_hash`),
    INDEX `platform_password_resets_expires_at_idx`(`expires_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `platform_webauthn_credentials` (
    `id` INTEGER UNSIGNED NOT NULL AUTO_INCREMENT,
    `platform_user_id` INTEGER UNSIGNED NOT NULL,
    `credential_id` VARBINARY(255) NOT NULL,
    `public_key` VARBINARY(1024) NOT NULL,
    `sign_count` BIGINT UNSIGNED NOT NULL DEFAULT 0,
    `transports` JSON NULL,
    `device_name` VARCHAR(100) NULL,
    `last_used_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `platform_webauthn_credentials_credential_id_key`(`credential_id`),
    INDEX `platform_webauthn_credentials_platform_user_id_idx`(`platform_user_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `platform_mfa_recovery_codes` (
    `id` INTEGER UNSIGNED NOT NULL AUTO_INCREMENT,
    `platform_user_id` INTEGER UNSIGNED NOT NULL,
    `code_hash` CHAR(64) NOT NULL,
    `used_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `platform_mfa_recovery_codes_platform_user_id_code_hash_key`(`platform_user_id`, `code_hash`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `permission_modules` (
    `key` VARCHAR(40) NOT NULL,
    `label` VARCHAR(80) NOT NULL,
    `description` VARCHAR(255) NULL,
    `sort_order` SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `default_for_all_tenants` BOOLEAN NOT NULL DEFAULT true,
    `synced_at` DATETIME(3) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `tenant_features` (
    `tenant_id` INTEGER UNSIGNED NOT NULL,
    `module_key` VARCHAR(40) NOT NULL,
    `max_level` ENUM('view', 'manage') NOT NULL,
    `updated_by_user_id` INTEGER UNSIGNED NULL,
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `tenant_features_module_key_idx`(`module_key`),
    PRIMARY KEY (`tenant_id`, `module_key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `role_envelopes` (
    `role` ENUM('admin', 'staff', 'reseller', 'assistant') NOT NULL,
    `module_key` VARCHAR(40) NOT NULL,
    `max_level` ENUM('view', 'manage') NOT NULL,
    `updated_by_user_id` INTEGER UNSIGNED NULL,
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `role_envelopes_module_key_idx`(`module_key`),
    PRIMARY KEY (`role`, `module_key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `auth_challenges` (
    `id` INTEGER UNSIGNED NOT NULL AUTO_INCREMENT,
    `purpose` ENUM('mfa_login', 'passkey_login', 'passkey_register') NOT NULL,
    `challenge_hash` CHAR(64) NOT NULL,
    `principal_type` ENUM('tenant_user', 'platform_user') NULL,
    `tenant_id` INTEGER UNSIGNED NULL,
    `user_id` INTEGER UNSIGNED NULL,
    `expires_at` DATETIME(3) NOT NULL,
    `used_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `auth_challenges_challenge_hash_key`(`challenge_hash`),
    INDEX `auth_challenges_expires_at_idx`(`expires_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `platform_meta` (
    `key` VARCHAR(60) NOT NULL,
    `value` JSON NOT NULL,
    `updated_at` DATETIME(3) NOT NULL,

    PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `login_identifiers` (
    `id` INTEGER UNSIGNED NOT NULL AUTO_INCREMENT,
    `type` ENUM('username', 'email', 'passkey_handle') NOT NULL,
    `value` VARCHAR(190) NOT NULL,
    `principal_type` ENUM('tenant_user', 'platform_user') NOT NULL,
    `tenant_id` INTEGER UNSIGNED NULL,
    `user_id` INTEGER UNSIGNED NULL,
    `status` ENUM('reserved', 'active') NOT NULL DEFAULT 'reserved',
    `reserved_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `login_identifiers_tenant_id_user_id_idx`(`tenant_id`, `user_id`),
    INDEX `login_identifiers_status_reserved_at_idx`(`status`, `reserved_at`),
    UNIQUE INDEX `login_identifiers_type_value_key`(`type`, `value`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `tenant_migration_runs` (
    `id` INTEGER UNSIGNED NOT NULL AUTO_INCREMENT,
    `target_version` VARCHAR(255) NOT NULL,
    `status` ENUM('running', 'succeeded', 'failed', 'aborted') NOT NULL DEFAULT 'running',
    `started_by` VARCHAR(120) NULL,
    `summary` JSON NULL,
    `started_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `finished_at` DATETIME(3) NULL,

    INDEX `tenant_migration_runs_started_at_idx`(`started_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `tenant_migration_results` (
    `id` INTEGER UNSIGNED NOT NULL AUTO_INCREMENT,
    `run_id` INTEGER UNSIGNED NOT NULL,
    `tenant_id` INTEGER UNSIGNED NOT NULL,
    `from_version` VARCHAR(255) NULL,
    `to_version` VARCHAR(255) NULL,
    `outcome` ENUM('applied', 'up_to_date', 'failed', 'not_attempted') NOT NULL,
    `applied` JSON NULL,
    `error` TEXT NULL,
    `duration_ms` INTEGER UNSIGNED NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `tenant_migration_results_tenant_id_created_at_idx`(`tenant_id`, `created_at`),
    UNIQUE INDEX `tenant_migration_results_run_id_tenant_id_key`(`run_id`, `tenant_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `platform_audit_logs` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `actor_type` ENUM('platform_user', 'script', 'job') NOT NULL,
    `actor_user_id` INTEGER UNSIGNED NULL,
    `tenant_id` INTEGER UNSIGNED NULL,
    `action` VARCHAR(80) NOT NULL,
    `entity_type` VARCHAR(40) NOT NULL,
    `entity_id` VARCHAR(64) NULL,
    `before_json` JSON NULL,
    `after_json` JSON NULL,
    `ip` VARCHAR(45) NULL,
    `request_id` CHAR(36) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `platform_audit_logs_tenant_id_created_at_idx`(`tenant_id`, `created_at`),
    INDEX `platform_audit_logs_created_at_idx`(`created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `platform_job_runs` (
    `id` INTEGER UNSIGNED NOT NULL AUTO_INCREMENT,
    `job_name` VARCHAR(40) NOT NULL,
    `status` ENUM('running', 'succeeded', 'failed', 'skipped') NOT NULL,
    `stats` JSON NULL,
    `error_message` TEXT NULL,
    `started_at` DATETIME(3) NOT NULL,
    `finished_at` DATETIME(3) NULL,

    INDEX `platform_job_runs_job_name_started_at_idx`(`job_name`, `started_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `platform_job_locks` (
    `lock_key` VARCHAR(80) NOT NULL,
    `owner_id` VARCHAR(64) NOT NULL,
    `locked_until` DATETIME(3) NOT NULL,
    `updated_at` DATETIME(3) NOT NULL,

    PRIMARY KEY (`lock_key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `tenant_databases` ADD CONSTRAINT `tenant_databases_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `tenant_supplier_connections` ADD CONSTRAINT `tenant_supplier_connections_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `platform_password_resets` ADD CONSTRAINT `platform_password_resets_platform_user_id_fkey` FOREIGN KEY (`platform_user_id`) REFERENCES `platform_users`(`id`) ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `platform_webauthn_credentials` ADD CONSTRAINT `platform_webauthn_credentials_platform_user_id_fkey` FOREIGN KEY (`platform_user_id`) REFERENCES `platform_users`(`id`) ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `platform_mfa_recovery_codes` ADD CONSTRAINT `platform_mfa_recovery_codes_platform_user_id_fkey` FOREIGN KEY (`platform_user_id`) REFERENCES `platform_users`(`id`) ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `tenant_features` ADD CONSTRAINT `tenant_features_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `tenant_features` ADD CONSTRAINT `tenant_features_module_key_fkey` FOREIGN KEY (`module_key`) REFERENCES `permission_modules`(`key`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `role_envelopes` ADD CONSTRAINT `role_envelopes_module_key_fkey` FOREIGN KEY (`module_key`) REFERENCES `permission_modules`(`key`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `login_identifiers` ADD CONSTRAINT `login_identifiers_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `tenant_migration_results` ADD CONSTRAINT `tenant_migration_results_run_id_fkey` FOREIGN KEY (`run_id`) REFERENCES `tenant_migration_runs`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `tenant_migration_results` ADD CONSTRAINT `tenant_migration_results_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Hand-written SQL appended to platform_init (schema-platform.md §3.1).
ALTER TABLE login_identifiers ADD CONSTRAINT chk_li_principal
  CHECK ((principal_type = 'tenant_user') = (tenant_id IS NOT NULL));
ALTER TABLE login_identifiers ADD CONSTRAINT chk_li_active_has_user
  CHECK (status = 'reserved' OR user_id IS NOT NULL);
ALTER TABLE login_identifiers ADD CONSTRAINT chk_li_username_no_at
  CHECK (type = 'email' OR LOCATE('@', value) = 0);
ALTER TABLE tenant_databases ADD CONSTRAINT chk_tdb_names
  CHECK (db_user = db_name AND db_name LIKE CONCAT('%\\_t\\_', tenant_id));

CREATE TRIGGER trg_platform_audit_no_update BEFORE UPDATE ON platform_audit_logs FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_audit_logs is append-only';
CREATE TRIGGER trg_platform_audit_no_delete BEFORE DELETE ON platform_audit_logs FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_audit_logs is append-only';
