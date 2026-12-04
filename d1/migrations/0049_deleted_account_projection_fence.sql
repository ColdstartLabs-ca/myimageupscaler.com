CREATE TRIGGER suppress_deleted_account_credit_balance
BEFORE INSERT ON credit_balance_projection
WHEN EXISTS (SELECT 1 FROM legacy_identity_blocks WHERE user_id=NEW.user_id AND deleted=1)
BEGIN
  SELECT RAISE(IGNORE);
END;

CREATE TRIGGER suppress_deleted_account_credit_transaction
BEFORE INSERT ON credit_transactions
WHEN EXISTS (SELECT 1 FROM legacy_identity_blocks WHERE user_id=NEW.user_id AND deleted=1)
BEGIN
  SELECT RAISE(IGNORE);
END;

CREATE TRIGGER suppress_deleted_account_reservation
BEFORE INSERT ON processing_credit_reservations
WHEN EXISTS (SELECT 1 FROM legacy_identity_blocks WHERE user_id=NEW.user_id AND deleted=1)
BEGIN
  SELECT RAISE(IGNORE);
END;
