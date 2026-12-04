CREATE TABLE email_provider_usage (
  id TEXT PRIMARY KEY NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('cloudflare', 'brevo', 'resend')),
  date TEXT NOT NULL,
  month TEXT NOT NULL,
  daily_requests INTEGER NOT NULL DEFAULT 0,
  monthly_credits INTEGER NOT NULL DEFAULT 0,
  last_daily_reset TEXT,
  last_monthly_reset TEXT,
  created_at TEXT,
  updated_at TEXT,
  UNIQUE (provider, month)
) WITHOUT ROWID;
