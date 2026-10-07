-- Only temporary asset grants receive TTL; legacy grants get a 30-minute migration grace.
ALTER TABLE secrets ADD COLUMN expires_at INTEGER;
UPDATE secrets
SET expires_at = ((CAST(strftime('%s', 'now') AS INTEGER) + 1) * 1000) + 1800000
WHERE scope = 'storefront-asset-access' AND expires_at IS NULL;
CREATE INDEX secrets_scope_expiry ON secrets(scope, expires_at, id);
