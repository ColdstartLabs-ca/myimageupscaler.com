CREATE INDEX gallery_auth_activity_age ON gallery_auth_activity(observed_at, user_id);

CREATE INDEX gallery_expiry_reservation_age ON processing_credit_reservations(user_id, created_at);

CREATE VIEW gallery_expiry_account_state AS
SELECT p.id AS user_id, u.name, u.email, u.emailVerified AS email_verified,
  a.observed_at AS auth_activity,
  max(a.observed_at, COALESCE((
    SELECT max(substr(si.created_at, 1, 19) || '.' ||
      replace(printf('%-6s', replace(substr(si.created_at, 21, 6), 'Z', '')), ' ', '0') || 'Z')
    FROM saved_images si WHERE si.user_id = p.id
  ), ''), COALESCE((
    SELECT max(substr(r.created_at, 1, 19) || '.' ||
      replace(printf('%-6s', replace(substr(r.created_at, 21, 6), 'Z', '')), ' ', '0') || 'Z')
    FROM processing_credit_reservations r WHERE r.user_id = p.id
  ), '')) AS activity_anchor,
  EXISTS (SELECT 1 FROM saved_images si WHERE si.user_id = p.id) AS has_gallery,
  (COALESCE(p.subscription_tier, 'free') <> 'free'
    OR COALESCE(p.subscription_status, '') IN ('active', 'trialing')
    OR EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = p.id AND s.status IN ('active', 'trialing'))
    OR COALESCE(b.purchased, 0) > 0
    OR EXISTS (SELECT 1 FROM credit_transactions t WHERE t.user_id = p.id AND t.amount > 0
      AND t.type IN ('purchase', 'subscription'))) AS is_paid,
  (b.user_id IS NOT NULL) AS balance_known
FROM profiles p
LEFT JOIN "user" u ON u.id = p.id
LEFT JOIN gallery_auth_activity a ON a.user_id = p.id
LEFT JOIN credit_balance_projection b ON b.user_id = p.id;

CREATE VIEW gallery_expiry_warning_queue_state AS
WITH warning AS (
  SELECT q.id, q.user_id, q.recipient_email,
    json_extract(q.metadata, '$.activity_anchor') AS anchor,
    json_extract(q.metadata, '$.notice_id') AS notice_id
  FROM email_lifecycle_queue q
  WHERE q.campaign_key = 'gallery_expiry_warning' AND q.status = 'pending'
    AND q.delivery_started_at IS NULL AND q.sent_at IS NULL
)
SELECT w.id, CASE
  WHEN a.is_paid THEN 'gallery_expiry_user_paid'
  WHEN COALESCE(a.has_gallery, 0) = 0 THEN 'gallery_expiry_gallery_empty'
  WHEN a.activity_anchor IS NULL OR a.balance_known = 0 THEN 'gallery_expiry_activity_unavailable'
  WHEN a.email_verified IS NOT 1 OR a.email IS NOT w.recipient_email THEN 'gallery_expiry_identity_changed'
  WHEN n.activity_anchor IS NOT a.activity_anchor OR n.warning_sent_at IS NOT NULL
    OR julianday(w.anchor) IS NULL
    OR unixepoch(substr(n.activity_anchor, 1, 19) || 'Z') IS NOT
      unixepoch(substr(w.anchor, 1, 19) || CASE WHEN substr(w.anchor, -1) = 'Z' THEN 'Z' ELSE substr(w.anchor, -6) END)
    OR CAST('0.' || substr(n.activity_anchor, 21, 6) AS REAL) IS NOT
      CAST('0.' || CASE WHEN substr(w.anchor, 20, 1) = '.' THEN
        substr(w.anchor, 21, length(w.anchor) - 20 - CASE WHEN substr(w.anchor, -1) = 'Z' THEN 1 ELSE 6 END)
      ELSE '' END AS REAL)
    THEN 'gallery_expiry_anchor_changed'
  ELSE NULL
END AS reason
FROM warning w
LEFT JOIN gallery_expiry_account_state a ON a.user_id = w.user_id
LEFT JOIN gallery_expiry_notices n ON n.id = w.notice_id AND n.user_id = w.user_id;
