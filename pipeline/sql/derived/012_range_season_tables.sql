-- Migrated from pipeline/src/features/range_season/schema.sql (kept: the feature's tests and run script apply it to bare test databases).
-- "Two homes" (range_season), additions to 004's range_season table (share by 25 km cell and
-- season). The integration step turns this into a numbered migration in sql/derived/.
-- Like every feature table these hold only 'ok' and 'limited' results; the species'
-- feature_status row (feature 'range_season') carries the status of every active species.

-- The same by district (scope_code from the cube), for the district fallback and bundles
CREATE TABLE IF NOT EXISTS range_season_district (
  release_id TEXT, taxon_id TEXT, scope_code TEXT,
  season TEXT CHECK (season IN ('winter', 'summer')),
  n_lists INTEGER, n_hits INTEGER, freq DOUBLE,
  n_breeding INTEGER,                  -- outings with a breeding code
  model_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok', 'limited', 'too_few', 'not_applicable')),
  PRIMARY KEY (release_id, taxon_id, scope_code, season)
);

-- One row per species with a result: each season across India, and whether the ranges differ
CREATE TABLE IF NOT EXISTS range_season_species (
  release_id TEXT, taxon_id TEXT,
  year_from SMALLINT, year_to SMALLINT,
  level TEXT CHECK (level IN ('cell', 'district')),  -- where the overlap was read
  overlap DOUBLE,                      -- relative overlap: D between seasons / D within, capped at 1
  overlap_raw DOUBLE,                  -- Schoener's D between the seasons on all years
  within DOUBLE,                       -- D within a season, odd vs even years (the noise floor)
  is_distinct BOOLEAN,                 -- separate summer and winter ranges in India
  n_units INTEGER,                     -- cells (or districts) sampled in both seasons with the species
  flag TEXT,                           -- 'resident-shift' or NULL
  w_lists INTEGER, w_hits INTEGER, w_freq DOUBLE, w_breeding INTEGER, w_cells INTEGER, w_lat DOUBLE,
  s_lists INTEGER, s_hits INTEGER, s_freq DOUBLE, s_breeding INTEGER, s_cells INTEGER, s_lat DOUBLE,
  model_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok', 'limited', 'too_few', 'not_applicable')),
  PRIMARY KEY (release_id, taxon_id)
);
