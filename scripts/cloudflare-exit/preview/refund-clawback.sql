INSERT INTO profiles (id, stripe_customer_id, created_at, updated_at)
VALUES
  ('26143a65-a908-44f2-a40d-7fa5187402fa', 'cus_preview_refund_v2',
   '2026-12-04T04:00:00.000Z', '2026-12-04T04:00:00.000Z'),
  ('4692092d-9d46-49d5-b784-f26fbef2a759', 'cus_preview_invoice_refund_v2',
   '2026-12-04T04:00:00.000Z', '2026-12-04T04:00:00.000Z')
ON CONFLICT(id) DO NOTHING;
