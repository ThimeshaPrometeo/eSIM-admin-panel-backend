-- Hand-written SQL for phase5_alerts_documents (schema-tenant.md §3.1, §3.2). Applied by the Phase 1
-- verification today.
ALTER TABLE invoices ADD CONSTRAINT chk_inv_number_when_issued CHECK ((status = 'issued') = (number IS NOT NULL));
ALTER TABLE invoices ADD CONSTRAINT chk_inv_credit_note_ref    CHECK (doc_type <> 'credit_note' OR references_invoice_id IS NOT NULL);
ALTER TABLE invoices ADD CONSTRAINT chk_inv_receipt_topup      CHECK (doc_type <> 'receipt' OR topup_request_id IS NOT NULL);
ALTER TABLE invoices ADD CONSTRAINT chk_inv_statement_period   CHECK (doc_type <> 'statement' OR (period_start IS NOT NULL AND period_end IS NOT NULL));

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
CREATE TRIGGER trg_invoice_items_immutable_ins BEFORE INSERT ON invoice_items FOR EACH ROW
BEGIN
  IF (SELECT status FROM invoices WHERE id = NEW.invoice_id) = 'issued' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'issued documents are immutable';
  END IF;
END;
CREATE TRIGGER trg_invoice_items_immutable_upd BEFORE UPDATE ON invoice_items FOR EACH ROW
BEGIN
  IF (SELECT status FROM invoices WHERE id = OLD.invoice_id) = 'issued'
     OR (SELECT status FROM invoices WHERE id = NEW.invoice_id) = 'issued' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'issued documents are immutable';
  END IF;
END;
CREATE TRIGGER trg_invoice_items_immutable_del BEFORE DELETE ON invoice_items FOR EACH ROW
BEGIN
  IF (SELECT status FROM invoices WHERE id = OLD.invoice_id) = 'issued' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'issued documents are immutable';
  END IF;
END;
