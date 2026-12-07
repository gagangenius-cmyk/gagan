-- Workspace offboarding: a cancelled workspace is kept (restorable) until
-- purge_after, then its database and files are deleted and the row is
-- anonymised (purged_at set). Payments stay, as accounting records.
ALTER TABLE tenants
  ADD COLUMN cancelled_at DATETIME NULL AFTER status,
  ADD COLUMN purge_after DATETIME NULL AFTER cancelled_at,
  ADD COLUMN purged_at DATETIME NULL AFTER purge_after,
  ADD KEY idx_tenants_purge (status, purge_after);
