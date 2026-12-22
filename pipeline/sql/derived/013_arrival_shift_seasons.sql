-- Migrated from pipeline/src/features/arrival_shift/schema.sql (kept: the feature's tests and run script apply it to bare test databases).
SELECT error('arrival_shift has rows; empty it before migrating') WHERE EXISTS (SELECT 1 FROM arrival_shift);
-- Arrival shift: replaces 004's empty arrival_shift with one that has a row per season, and
-- adds arrival_shift_year. To become a numbered migration in pipeline/sql/derived/ at
-- integration (arrival_shift is empty until this feature runs, so dropping it loses nothing).
-- The run script and the tests apply this file only while arrival_shift has no season column
-- (schema.ts).
--   arrival_shift.season       'main' or 'second' (phenology's two_peaks, e.g. spring and
--                              autumn passage): each season's arrival has its own trend
--   arrival_shift.arrive_week  the pooled (phenology) arrival week the offsets are measured from
--   arrival_shift_year         the arrival in each year that passed the minimum samples: the
--                              points the trend is fitted through
--     year          the season's year: calendar year of the pooled arrival week in its frame
--     arrive_week   calendar week48 the year's share first reaches half its own peak
--     offset_days   interpolated crossing, in days from arrive_week (negative: earlier)
--     min_lists     fewest smoothed rate-usable outings in a week from the search start to the peak
--     peak_hits     smoothed outings reporting it in the year's peak week
-- region_year_week (004) keeps one row per region, year and week for the arrival years of
-- either season; its status is the region's best.
DROP TABLE IF EXISTS arrival_shift;
CREATE TABLE arrival_shift (
  release_id TEXT, taxon_id TEXT, scope_code TEXT,
  season TEXT CHECK (season IN ('main', 'second')),
  arrive_week SMALLINT,
  year_from SMALLINT, year_to SMALLINT, n_years SMALLINT,
  days_per_decade DOUBLE,              -- negative: arriving earlier
  days_per_decade_lo DOUBLE, days_per_decade_hi DOUBLE,  -- 95% interval
  model_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok', 'limited', 'too_few', 'not_applicable')),
  PRIMARY KEY (release_id, taxon_id, scope_code, season)
);

DROP TABLE IF EXISTS arrival_shift_year;
CREATE TABLE arrival_shift_year (
  release_id TEXT, taxon_id TEXT, scope_code TEXT,
  season TEXT CHECK (season IN ('main', 'second')),
  year SMALLINT,
  arrive_week SMALLINT, offset_days DOUBLE,
  min_lists INTEGER, peak_hits INTEGER,
  model_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok', 'limited', 'too_few', 'not_applicable')),
  PRIMARY KEY (release_id, taxon_id, scope_code, season, year)
);
