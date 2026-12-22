-- Migrated from pipeline/src/features/phenology/schema.sql (kept: the feature's tests and run script apply it to bare test databases).
-- Arrival and departure (phenology): columns the feature adds to 004's phenology table.
-- To become a numbered migration in pipeline/sql/derived/ at integration; IF NOT EXISTS lets
-- the feature's own tests and run script apply it to a database that may already have them.
--   arrive_week, depart_week  week48 of arrival and departure (the site's Arriving / Leaving
--                             filter works in weeks; arrive_doy and depart_doy are the first day
--                             of the arrival week and the last day of the departure week)
--   second_*                  the second season when flagged two_peaks (e.g. spring and
--                             autumn passage)
--   peak_freq                 smoothed share of rate-usable outings at the peak
--   n_lists, n_hits           rate-usable outings, and those reporting it, in the window
ALTER TABLE phenology ADD COLUMN IF NOT EXISTS arrive_week SMALLINT;
ALTER TABLE phenology ADD COLUMN IF NOT EXISTS depart_week SMALLINT;
ALTER TABLE phenology ADD COLUMN IF NOT EXISTS second_arrive_week SMALLINT;
ALTER TABLE phenology ADD COLUMN IF NOT EXISTS second_peak_week SMALLINT;
ALTER TABLE phenology ADD COLUMN IF NOT EXISTS second_depart_week SMALLINT;
ALTER TABLE phenology ADD COLUMN IF NOT EXISTS peak_freq DOUBLE;
ALTER TABLE phenology ADD COLUMN IF NOT EXISTS n_lists INTEGER;
ALTER TABLE phenology ADD COLUMN IF NOT EXISTS n_hits INTEGER;
