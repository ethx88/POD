-- Apply to D1 before deploying the scoped recovery runtime.
-- Additive indexes preserve existing records, including malformed historical JSON.
-- Malformed records remain untouched and are excluded from recovery queries.
CREATE INDEX IF NOT EXISTS customization_journal_scope_order
  ON records(CASE WHEN json_valid(data) THEN json_extract(data,'$.scopeKey') END,updated_at,id)
  WHERE collection = 'customizations' AND CASE WHEN json_valid(data) THEN json_extract(data,'$.kind') END IN ('snapshot-write','template-import-write');
CREATE INDEX IF NOT EXISTS customization_snapshot_template
  ON records(CASE WHEN json_valid(data) THEN json_extract(data,'$.templateId') END)
  WHERE collection = 'customizations' AND CASE WHEN json_valid(data) THEN json_extract(data,'$.kind') END = 'snapshot';
CREATE INDEX IF NOT EXISTS customization_snapshot_legacy_reference
  ON records(CASE WHEN json_valid(data) THEN json_extract(data,'$.productId') END,CASE WHEN json_valid(data) THEN json_extract(data,'$.template.version') END)
  WHERE collection = 'customizations' AND CASE WHEN json_valid(data) THEN json_extract(data,'$.kind') END = 'snapshot' AND CASE WHEN json_valid(data) THEN COALESCE(json_extract(data,'$.templateId'),'') END IN ('',0);
