-- Migrated from pipeline/src/features/gathering/schema.sql (kept: the feature's tests and run script apply it to bare test databases).
-- Gatherings (feature 'gathering'): replaces 004's gathering table, which is still empty.
-- To become a numbered migration in pipeline/sql/derived/ at integration.
--
-- 004 had kinds 'max_count' and 'hotspot' only, and nowhere to put a hotspot's window, its
-- share of the cell's sightings or how many years it held. This adds the kinds 'place' and
-- 'week' (where and when big flocks recur) and those columns. Place and week only, never an
-- observer or a checklist: raw records are not published (eBird terms).
--
-- A place-week is a detect_cube row: one district, 25 km cell, year and week48.
--   kind       one row per rank (1 = first)                       how_many            n_hits                         share
--   max_count  largest counts, one per district and year           the count           -                              -
--   place      districts where big flocks recur, most years first  largest count there place-weeks with a big flock   -
--   week       weeks big flocks are reported most, for the effort  largest count       place-weeks with a big flock   n_hits per 1,000 outings in India that week
--   hotspot    25 km cells where sightings spike in a short window largest count in it outings reporting it in it    the window's share of the cell's sightings
SELECT error('gathering has rows; empty it before migrating') WHERE EXISTS (SELECT 1 FROM gathering);
DROP TABLE gathering;
CREATE TABLE gathering (
  release_id TEXT, taxon_id TEXT,
  kind TEXT CHECK (kind IN ('max_count', 'place', 'week', 'hotspot')),
  rank SMALLINT,                       -- 1 = first
  how_many INTEGER,                    -- largest numeric count; NULL when only 'X' (hotspot)
  scope_code TEXT,                     -- district (or state when it has no district)
  cell25 TEXT,                         -- 25 km cell of the largest count, or the hotspot's cell
  year SMALLINT,                       -- max_count: its year; place: latest year with a big flock
  week48 SMALLINT,                     -- max_count: its week; place: usual week; week; hotspot: first week
  week48_to SMALLINT,                  -- hotspot: last week of the window (wraps past 48)
  n_years SMALLINT,                    -- place, week, hotspot: years it happened
  n_hits INTEGER,                      -- see the table above
  share DOUBLE,                        -- see the table above
  lift DOUBLE,                         -- hotspot: share / the window's share of the cell's outings
  big_flock INTEGER,                   -- place, week: the species' big-flock bar (rules.bigQuantile)
  model_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok', 'limited', 'too_few', 'not_applicable')),
  PRIMARY KEY (release_id, taxon_id, kind, rank)
);
