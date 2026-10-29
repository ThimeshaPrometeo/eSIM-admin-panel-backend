-- Hand-written SQL appended to phase1_core (schema-tenant.md §3.1, §3.2).
ALTER TABLE tenant ADD CONSTRAINT chk_tenant_singleton CHECK (singleton = 1);
ALTER TABLE users ADD CONSTRAINT chk_users_reseller_link
  CHECK ((role IN ('reseller','assistant')) = (reseller_id IS NOT NULL));
ALTER TABLE users ADD CONSTRAINT chk_users_staff_role
  CHECK (role <> 'staff' OR staff_role_id IS NOT NULL);
ALTER TABLE staff_role_permissions ADD CONSTRAINT chk_srp_manage_implies_view
  CHECK (can_manage = 0 OR can_view = 1);
ALTER TABLE user_permissions ADD CONSTRAINT chk_up_manage_implies_view
  CHECK (can_manage = 0 OR can_view = 1);

CREATE TRIGGER trg_tenant_id_fixed BEFORE UPDATE ON tenant FOR EACH ROW
BEGIN
  IF NEW.id <> OLD.id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'tenant.id is fixed';
  END IF;
END;

CREATE TRIGGER trg_audit_logs_no_update BEFORE UPDATE ON audit_logs FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit_logs is append-only';
CREATE TRIGGER trg_audit_logs_no_delete BEFORE DELETE ON audit_logs FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit_logs is append-only';
