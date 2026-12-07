-- Billing (Stripe). One subscription per tenant; Stripe is the source of
-- truth and these rows mirror it (written only by the webhook handler and the
-- seat sync), plus the trial a self-serve signup starts with.

-- Trial without a card: the workspace is fully usable until trial_ends_at,
-- then read-only until a plan is bought. NULL = no trial clock (tenants an
-- operator created or adopted, billed outside Stripe or not at all).
ALTER TABLE tenants
  ADD COLUMN trial_ends_at DATETIME NULL AFTER plan,
  ADD COLUMN past_due_since DATETIME NULL AFTER trial_ends_at;

CREATE TABLE IF NOT EXISTS tenant_subscriptions (
  tenant_id INT NOT NULL PRIMARY KEY,
  stripe_customer_id VARCHAR(255) NOT NULL,
  stripe_subscription_id VARCHAR(255) NULL,
  -- Stripe's subscription status as last seen (trialing, active, past_due,
  -- unpaid, canceled, incomplete, incomplete_expired, paused).
  stripe_status VARCHAR(32) NULL,
  plan VARCHAR(40) NULL,
  billing_interval ENUM('month','year') NULL,
  -- Seats bought on top of the plan's included seats (the seat line item).
  extra_seats INT NOT NULL DEFAULT 0,
  current_period_end DATETIME NULL,
  cancel_at_period_end TINYINT(1) NOT NULL DEFAULT 0,
  billing_email VARCHAR(255) NULL,
  last_event_at DATETIME NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_tenant_subscriptions_customer (stripe_customer_id),
  UNIQUE KEY uq_tenant_subscriptions_subscription (stripe_subscription_id),
  CONSTRAINT fk_tenant_subscriptions_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Every webhook event once: a replayed or duplicated delivery is acknowledged
-- without being applied again.
CREATE TABLE IF NOT EXISTS stripe_events (
  id VARCHAR(255) NOT NULL PRIMARY KEY,
  type VARCHAR(100) NOT NULL,
  tenant_id INT NULL,
  received_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  processed_at DATETIME NULL,
  error TEXT NULL,
  KEY idx_stripe_events_tenant (tenant_id, received_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Daily usage snapshot per tenant (seats, branches, leads, stored files).
CREATE TABLE IF NOT EXISTS tenant_usage (
  tenant_id INT NOT NULL,
  usage_date DATE NOT NULL,
  seats INT NOT NULL DEFAULT 0,
  branches INT NOT NULL DEFAULT 0,
  leads INT NOT NULL DEFAULT 0,
  storage_bytes BIGINT NOT NULL DEFAULT 0,
  recorded_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tenant_id, usage_date),
  CONSTRAINT fk_tenant_usage_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
