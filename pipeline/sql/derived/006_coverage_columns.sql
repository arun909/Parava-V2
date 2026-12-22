-- Migrated from pipeline/src/features/coverage/schema.sql (kept: the feature's tests and run script apply it to bare test databases).
-- Coverage gaps (pipeline/src/features/coverage/): columns 004's coverage table lacks.
-- For the integration step to turn into a numbered migration in sql/derived/. The table is
-- empty until the feature first runs, and DuckDB can't add a column with a CHECK, so the
-- feature keeps level, band and status to their values (check.ts fails a refresh otherwise).
--
-- One row per release, place (district, or state) and season (shared/src/coverage.ts):
--   level           'district' (IN-KL-TV) or 'state' (IN-KL; every outing in the state)
--   year_from/to    the window, the last 10 full years in the release
--   n_cells         25 km cells with a rate-usable outing in the season and window
--   n_cells_known   25 km cells the place has ever had an outing in (any year or season)
--   band            'none', 'thin', 'fair', 'good': rate-usable outings per month and year
--   gap_rank        1 = the biggest gap among places of the level in the season; ties share it
--   gap_rank_state  districts: the same rank among the districts of the state; NULL for states
-- The existing columns: n_years = years of the window with data in the season, n_rate and
-- n_all = rate-usable and all outings in the window, status 'ok' or 'limited' (few years).
ALTER TABLE coverage ADD COLUMN IF NOT EXISTS level TEXT;
ALTER TABLE coverage ADD COLUMN IF NOT EXISTS year_from SMALLINT;
ALTER TABLE coverage ADD COLUMN IF NOT EXISTS year_to SMALLINT;
ALTER TABLE coverage ADD COLUMN IF NOT EXISTS n_cells SMALLINT;
ALTER TABLE coverage ADD COLUMN IF NOT EXISTS n_cells_known SMALLINT;
ALTER TABLE coverage ADD COLUMN IF NOT EXISTS band TEXT;
ALTER TABLE coverage ADD COLUMN IF NOT EXISTS gap_rank SMALLINT;
ALTER TABLE coverage ADD COLUMN IF NOT EXISTS gap_rank_state SMALLINT;
