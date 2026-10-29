-- Hand-written SQL for phase3_money_selling (schema-tenant.md §3.1, §3.2). Applied by the Phase 1
-- verification today; the wallet back-fill is added when the phase ships.
ALTER TABLE wallets ADD CONSTRAINT chk_wallets_owner      CHECK ((owner_type = 'reseller') = (reseller_id IS NOT NULL));
ALTER TABLE wallets ADD CONSTRAINT chk_wallets_owner_key  CHECK (owner_key = IFNULL(reseller_id, 0));
ALTER TABLE wallets ADD CONSTRAINT chk_wallets_amounts
  CHECK (reserved_amount >= 0 AND available_amount >= 0 AND outstanding_amount >= 0
         AND available_amount = balance - reserved_amount);
ALTER TABLE sale_caps ADD CONSTRAINT chk_sale_caps_used CHECK (used_count >= 0);
ALTER TABLE wallet_holds ADD CONSTRAINT chk_holds_amounts
  CHECK (amount > 0 AND consumed_amount >= 0 AND posted_amount >= 0 AND posted_amount <= consumed_amount);
ALTER TABLE wallet_holds ADD CONSTRAINT chk_holds_waiting_clean
  CHECK (status <> 'waiting' OR (consumed_amount = 0 AND posted_amount = 0) OR consumed_amount > 0);
ALTER TABLE usage_charges ADD CONSTRAINT chk_uc_amounts CHECK (amount >= 0 AND cost_amount >= 0 AND uncollected_amount >= 0);
ALTER TABLE usage_charges ADD CONSTRAINT chk_uc_posted  CHECK ((status = 'posted') = (ledger_entry_id IS NOT NULL));
ALTER TABLE wallet_ledger  ADD CONSTRAINT chk_ledger_amount  CHECK (amount <> 0);
ALTER TABLE topup_requests ADD CONSTRAINT chk_topup_amount   CHECK (amount > 0);

CREATE TRIGGER trg_ledger_no_update BEFORE UPDATE ON wallet_ledger FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'wallet_ledger is append-only';
CREATE TRIGGER trg_ledger_no_delete BEFORE DELETE ON wallet_ledger FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'wallet_ledger is append-only';
