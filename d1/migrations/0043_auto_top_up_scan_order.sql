ALTER TABLE auto_top_up_settings ADD COLUMN last_charge_scan_at TEXT;

CREATE INDEX auto_top_up_scan_order ON auto_top_up_settings(last_charge_scan_at, user_id)
  WHERE enabled = 1 AND pending_enabled = 0 AND stripe_payment_method_id IS NOT NULL;
