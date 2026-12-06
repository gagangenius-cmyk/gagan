-- Client-portal temporary passwords were stored in plaintext alongside their
-- bcrypt hash (crm_client_credentials.temporary_password). The app no longer
-- writes or reads this column: a temporary password is shown/emailed once at
-- generation time and only its hash is kept. Wipe every stored plaintext copy.
--
-- Clients who have not yet logged in can still use the password they were
-- emailed (the hash in password_hash is unchanged); staff can issue a new one
-- from the Opportunity Flow wizard's "Generate Client Portal" button.
UPDATE crm_client_credentials
SET temporary_password = NULL
WHERE temporary_password IS NOT NULL;
