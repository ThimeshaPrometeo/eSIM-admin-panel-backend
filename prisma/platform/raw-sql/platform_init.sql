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
