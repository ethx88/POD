-- Permanent attempt cancellation fences: no expiry assumes no upper bound on late writes.
CREATE TABLE IF NOT EXISTS snapshot_write_cancellations (
  write_id TEXT PRIMARY KEY,
  canceled_at TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  asset_ids TEXT NOT NULL,
  last_checked_at INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS snapshot_write_cancellations_scope_check
  ON snapshot_write_cancellations(scope_key,last_checked_at,write_id);
