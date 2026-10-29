-- Hand-written SQL for phase2_catalogue (schema-tenant.md §3.1). Applied by the Phase 1 verification today.
ALTER TABLE price_list_rates ADD CONSTRAINT chk_rates_positive CHECK (cost_per_mb >= 0);
ALTER TABLE discounts ADD CONSTRAINT chk_discounts_percent  CHECK (percent > 0 AND percent < 100);
ALTER TABLE discounts ADD CONSTRAINT chk_discounts_plan_key CHECK (plan_key = IFNULL(plan_id, 0));
