CREATE INDEX profiles_created_id ON profiles(created_at, id);
CREATE INDEX email_lifecycle_queue_user_history ON email_lifecycle_queue(user_id, status, created_at DESC);
