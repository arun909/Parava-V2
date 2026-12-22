-- Migrated from pipeline/src/features/year_vs_normal/schema.sql (kept: the feature's tests and run script apply it to bare test databases).
-- year_vs_normal (004) gains what the feature writes besides 004's columns. Integration turns
-- this into a numbered migration in pipeline/sql/derived/.
--   label    how the week compares with the normal range: 'above', 'within', 'below'
--            (DuckDB can't add a column with a CHECK; check.ts holds labels to the rule)
--   n_years  normal years with enough outings that week (the range is read from them)
ALTER TABLE year_vs_normal ADD COLUMN IF NOT EXISTS label TEXT;
ALTER TABLE year_vs_normal ADD COLUMN IF NOT EXISTS n_years SMALLINT;
