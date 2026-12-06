CREATE INDEX subscription_retention_events_user ON subscription_retention_events(user_id);

CREATE TRIGGER capture_subscription_retention_state
AFTER UPDATE OF cancel_at_period_end, status ON subscriptions
WHEN NEW.cancel_at_period_end IS NOT OLD.cancel_at_period_end OR NEW.status IS NOT OLD.status
BEGIN
  INSERT INTO subscription_retention_events(
    id,event_key,subscription_id,user_id,event_type,variant,current_price_id
  )
  SELECT lower(hex(randomblob(16))),outcome || ':' || NEW.id,NEW.id,NEW.user_id,outcome,
    CASE WHEN EXISTS (
      SELECT 1 FROM subscription_retention_events WHERE subscription_id = NEW.id AND user_id = NEW.user_id
        AND event_type = 'offer_shown'
    ) THEN 'treatment' ELSE 'holdout' END,NEW.price_id
  FROM (
    SELECT CASE
      WHEN EXISTS (
        SELECT 1 FROM subscription_retention_events WHERE subscription_id = NEW.id AND user_id = NEW.user_id
          AND event_type = 'offer_accepted'
      ) THEN 'later_cancellation'
      WHEN NEW.status = 'canceled' AND OLD.status IS NOT 'canceled' THEN 'cancellation_completed'
      ELSE 'cancellation_scheduled'
    END AS outcome
  )
  WHERE (NEW.status = 'canceled' AND OLD.status IS NOT 'canceled')
    OR (NEW.cancel_at_period_end = 1 AND OLD.cancel_at_period_end IS NOT 1)
  ON CONFLICT(event_key) DO NOTHING;

  UPDATE email_lifecycle_queue
  SET status = 'cancelled', reason = 'subscription_cancellation_state_changed',
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), processing_claim_id = NULL, processing_claimed_at = NULL
  WHERE user_id = NEW.user_id AND status = 'pending' AND campaign_key = 'cancelled-period-ending'
    AND delivery_started_at IS NULL;
END;

CREATE TRIGGER block_stale_retention_email_insert
AFTER INSERT ON email_lifecycle_queue
WHEN NEW.campaign_key = 'cancelled-period-ending' AND NEW.status = 'pending'
  AND NEW.delivery_started_at IS NULL
  AND EXISTS (SELECT 1 FROM subscription_retention_events WHERE user_id = NEW.user_id)
BEGIN
  UPDATE email_lifecycle_queue SET status = 'cancelled', reason = 'subscription_retention_state_changed',
    processing_claim_id = NULL, processing_claimed_at = NULL
  WHERE id = NEW.id;
END;

CREATE TRIGGER block_stale_retention_email_requeue
AFTER UPDATE OF status ON email_lifecycle_queue
WHEN NEW.campaign_key = 'cancelled-period-ending' AND NEW.status = 'pending'
  AND NEW.delivery_started_at IS NULL
  AND EXISTS (SELECT 1 FROM subscription_retention_events WHERE user_id = NEW.user_id)
BEGIN
  UPDATE email_lifecycle_queue SET status = 'cancelled', reason = 'subscription_retention_state_changed',
    processing_claim_id = NULL, processing_claimed_at = NULL
  WHERE id = NEW.id;
END;
