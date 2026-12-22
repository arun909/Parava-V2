-- Migrated from pipeline/src/features/district_month/schema.sql (kept: the feature's tests and run script apply it to bare test databases).
-- District calendar (pipeline/src/features/district_month/). For the integration step to turn
-- into a numbered migration in pipeline/sql/derived/; until then build.ts applies it if missing.
--
-- district_month (004) gains the species' standing in the district, the same in every month
-- row: 'resident' or 'visitor' (DM_RULES and dmLocalStatus in shared/src/district_month.ts).
-- DuckDB can't add a column with a CHECK; check.ts holds it to the two values.
ALTER TABLE district_month ADD COLUMN IF NOT EXISTS local_status TEXT;

-- One row per district and counted month (DM_RULES.minMonthLists rate-usable outings or more
-- over the window): how many species the month holds and how many are visitors. 'limited' when
-- the month has fewer than DM_RULES.okMonthLists outings.
CREATE TABLE IF NOT EXISTS district_month_summary (
  release_id TEXT, scope_code TEXT, month SMALLINT,
  n_lists INTEGER NOT NULL,            -- rate-usable outings over the window
  n_species INTEGER NOT NULL,          -- species on the calendar recorded in the month
  n_resident INTEGER NOT NULL,
  n_visitor INTEGER NOT NULL,
  visitor_share DOUBLE,                -- n_visitor / n_species, NULL when no species
  model_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok', 'limited', 'too_few', 'not_applicable')),
  PRIMARY KEY (release_id, scope_code, month)
);
