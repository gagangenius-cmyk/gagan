-- Billing (manual payments). A company pays (bank transfer or similar), the
-- platform operator confirms the payment in the platform console, and only
-- then is its workspace created or its paid period extended. Also the
-- platform console's own accounts and settings, and daily usage.

ALTER TABLE tenants
  -- Optional free trial an operator can grant (npm run tenancy -- tenant:create --trial-days).
  ADD COLUMN trial_ends_at DATETIME NULL AFTER plan,
  -- End of the paid period (NULL = not billed: operator-managed tenants).
  ADD COLUMN paid_until DATETIME NULL AFTER trial_ends_at,
  ADD COLUMN billing_interval ENUM('month','year') NULL AFTER paid_until,
  -- Users bought on top of the plan's included seats.
  ADD COLUMN extra_seats INT NOT NULL DEFAULT 0 AFTER billing_interval;

CREATE TABLE IF NOT EXISTS platform_admins (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(60) NOT NULL,
  name VARCHAR(120) NOT NULL,
  email VARCHAR(190) NULL,
  password_hash VARCHAR(100) NOT NULL,
  -- TOTP is mandatory: enrolled on first sign-in, required on every one.
  mfa_secret_encrypted TEXT NULL,
  mfa_enabled TINYINT(1) NOT NULL DEFAULT 0,
  status TINYINT(1) NOT NULL DEFAULT 1,
  last_login_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_platform_admins_username (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Payment instructions, currency and prices, edited in the console.
CREATE TABLE IF NOT EXISTS platform_settings (
  setting_key VARCHAR(80) NOT NULL PRIMARY KEY,
  setting_value TEXT NULL,
  updated_by VARCHAR(120) NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A company that signed up and has not been approved yet. Nothing is
-- provisioned until its payment is confirmed.
CREATE TABLE IF NOT EXISTS signup_requests (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  status ENUM('awaiting_payment','payment_submitted','processing','approved','rejected','expired') NOT NULL DEFAULT 'awaiting_payment',
  -- SHA-256 of the secret in the applicant's status link.
  access_token_hash CHAR(64) NOT NULL,
  company_name VARCHAR(120) NOT NULL,
  slug VARCHAR(42) NOT NULL,
  -- An address is held only while the request is open.
  open_slug VARCHAR(42) AS (CASE WHEN status IN ('awaiting_payment','payment_submitted','processing') THEN slug END) STORED,
  admin_name VARCHAR(100) NOT NULL,
  admin_email VARCHAR(190) NOT NULL,
  admin_username VARCHAR(40) NOT NULL,
  -- bcrypt of the chosen password; cleared once the workspace exists.
  password_hash VARCHAR(100) NULL,
  country VARCHAR(60) NOT NULL,
  plan VARCHAR(40) NOT NULL,
  billing_interval ENUM('month','year') NOT NULL,
  seats INT NOT NULL,
  ip VARCHAR(64) NULL,
  tenant_id INT NULL,
  review_note TEXT NULL,
  expires_at DATETIME NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_signup_requests_token (access_token_hash),
  UNIQUE KEY uq_signup_requests_open_slug (open_slug),
  KEY idx_signup_requests_status (status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Every payment: a new workspace (signup) or a renewal / plan change.
CREATE TABLE IF NOT EXISTS manual_payments (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  reference_code VARCHAR(20) NOT NULL,
  kind ENUM('signup','renewal') NOT NULL,
  signup_request_id INT NULL,
  tenant_id INT NULL,
  plan VARCHAR(40) NOT NULL,
  billing_interval ENUM('month','year') NOT NULL,
  seats INT NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  currency CHAR(3) NOT NULL,
  status ENUM('awaiting_payment','submitted','processing','confirmed','rejected','cancelled') NOT NULL DEFAULT 'awaiting_payment',
  payer_reference VARCHAR(255) NULL,
  payer_note TEXT NULL,
  submitted_at DATETIME NULL,
  reviewed_by VARCHAR(120) NULL,
  reviewed_at DATETIME NULL,
  review_note TEXT NULL,
  -- The paid-until date this payment set, once confirmed.
  period_end DATETIME NULL,
  created_by VARCHAR(120) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_manual_payments_reference (reference_code),
  KEY idx_manual_payments_status (status, created_at),
  KEY idx_manual_payments_tenant (tenant_id, created_at),
  CONSTRAINT fk_manual_payments_signup FOREIGN KEY (signup_request_id) REFERENCES signup_requests (id) ON DELETE SET NULL,
  CONSTRAINT fk_manual_payments_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE SET NULL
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
