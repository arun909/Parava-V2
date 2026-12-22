-- eBird data plan, Phase 1 (docs/Parava — eBird data plan.md, "Structure"). Schema only.
--   L1 clean    new columns on ebd_checklist and ebd_observation
--   L2 cube     species_profile, effort_cube, detect_cube (replace the unused effort, effort_cell)
--   L3 features release_id, model_version and status on every feature table, plus six new ones
--   bookkeeping feature_run
-- L2 and L3 keys start with release_id, so the current and previous release sit side by side
-- and a rollback needs no rebuild. L1 holds only the current release.
-- Portable types only (see base/001_sources.sql).

-- Tables this migration drops or rebuilds must still be empty: stop rather than lose rows.
SELECT error('004: ' || t || ' has rows; empty it before migrating')
FROM (
  SELECT 'effort' AS t WHERE EXISTS (SELECT 1 FROM effort)
  UNION ALL SELECT 'effort_cell' WHERE EXISTS (SELECT 1 FROM effort_cell)
  UNION ALL SELECT 'region_week' WHERE EXISTS (SELECT 1 FROM region_week)
  UNION ALL SELECT 'region_year_week' WHERE EXISTS (SELECT 1 FROM region_year_week)
  UNION ALL SELECT 'phenology' WHERE EXISTS (SELECT 1 FROM phenology)
  UNION ALL SELECT 'phenology_flag' WHERE EXISTS (SELECT 1 FROM phenology_flag)
  UNION ALL SELECT 'cell_week' WHERE EXISTS (SELECT 1 FROM cell_week)
  UNION ALL SELECT 'state_species' WHERE EXISTS (SELECT 1 FROM state_species)
);

-- ---- L1: clean tables
-- Nullable until the Phase 2 loader fills them; DuckDB can't add a column with a CHECK,
-- so era's values are the loader's to keep.
ALTER TABLE ebd_checklist ADD COLUMN group_key TEXT;    -- group_id if shared, else list_id: shared copies count once
ALTER TABLE ebd_checklist ADD COLUMN era TEXT;          -- 'sparse', 'growing', 'dense'
ALTER TABLE ebd_checklist ADD COLUMN rate_ok BOOLEAN;   -- complete; Traveling, Stationary or Area; <= 5 h, <= 10 km; has a position
-- The numeric count is how_many (002): 'X' is stored as NULL, so no separate count_n
ALTER TABLE ebd_observation ADD COLUMN breeding_code TEXT;  -- eBird BREEDING CODE, 'NY'
ALTER TABLE ebd_observation ADD COLUMN reviewed BOOLEAN;    -- REVIEWED: an eBird reviewer looked at it

-- ---- L2: species profile and cube

-- One row per active species: what each feature can produce for it
CREATE TABLE species_profile (
  release_id TEXT, taxon_id TEXT,
  ebd_name   TEXT,                     -- matched EBD scientific name, NULL when none
  data_tier  TEXT NOT NULL CHECK (data_tier IN ('A', 'B', 'C', 'none')),  -- A 1,000+ records, B 100-999, C 1-99, none
  movement   TEXT,                     -- SoIB migratory status: 'resident', 'winter-migrant', ...
  n_records  INTEGER NOT NULL,         -- species-on-checklist rows since 2000, what the tier is read from
  first_year SMALLINT, last_year SMALLINT,
  n_states   SMALLINT NOT NULL,
  PRIMARY KEY (release_id, taxon_id)
);

-- Outings per district, 25 km cell, year and week. The district is in the key, so a cell
-- that crosses a border splits cleanly. Outings are counted by group_key.
CREATE TABLE effort_cube (
  release_id TEXT, scope_code TEXT, cell25 TEXT, year SMALLINT, week48 SMALLINT,
  n_rate INTEGER NOT NULL,             -- rate-usable outings (rate_ok)
  n_all  INTEGER NOT NULL,             -- all outings
  PRIMARY KEY (release_id, scope_code, cell25, year, week48)
);

-- Outings reporting each species, on the same key. Sensitive species are masked here
-- (content/ebird/sensitive.json), so no feature can leak them.
CREATE TABLE detect_cube (
  release_id TEXT, scope_code TEXT, cell25 TEXT, year SMALLINT, week48 SMALLINT, taxon_id TEXT,
  hits_rate  INTEGER NOT NULL,         -- rate-usable outings reporting it
  hits_all   INTEGER NOT NULL,         -- all outings reporting it
  max_count  INTEGER,                  -- largest numeric count, NULL when only 'X'
  n_breeding INTEGER NOT NULL,         -- outings with a breeding code
  first_date DATE, last_date DATE,
  PRIMARY KEY (release_id, scope_code, cell25, year, week48, taxon_id)
);

DROP TABLE effort;
DROP TABLE effort_cell;

-- ---- L3: feature tables
-- Every feature writes a row for every active species, even with no result:
--   status  'ok' passed the thresholds; 'limited' only at a coarse level (state, not district);
--           'too_few' below the thresholds; 'not_applicable' the feature doesn't fit the species.
--   model_version  the feature's version, from the registry (pipeline/src/features/index.ts).
-- Value columns stay nullable, since a too_few or not_applicable row has no values.
-- The existing tables were empty and DuckDB can't change a primary key, so they are rebuilt.

DROP TABLE region_week;
DROP TABLE region_year_week;
DROP TABLE phenology;
DROP TABLE phenology_flag;
DROP TABLE cell_week;
DROP TABLE state_species;

-- Where and when: share of rate-usable outings with the species, with a 95% interval
CREATE TABLE region_week (
  release_id TEXT, taxon_id TEXT, scope_code TEXT, week48 SMALLINT,
  n_years SMALLINT, n_lists INTEGER, n_hits INTEGER,
  freq DOUBLE, freq_lo DOUBLE, freq_hi DOUBLE,
  model_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok', 'limited', 'too_few', 'not_applicable')),
  PRIMARY KEY (release_id, taxon_id, scope_code, week48)
);

CREATE TABLE cell_week (
  release_id TEXT, taxon_id TEXT, cell25 TEXT, week48 SMALLINT,
  n_lists INTEGER, n_hits INTEGER,
  freq DOUBLE, freq_lo DOUBLE, freq_hi DOUBLE,
  model_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok', 'limited', 'too_few', 'not_applicable')),
  PRIMARY KEY (release_id, taxon_id, cell25, week48)
);

-- Arrival shift: weekly share year by year, which the per-year arrival week is read from
CREATE TABLE region_year_week (
  release_id TEXT, taxon_id TEXT, scope_code TEXT, year SMALLINT, week48 SMALLINT,
  n_lists INTEGER, n_hits INTEGER, freq DOUBLE,
  model_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok', 'limited', 'too_few', 'not_applicable')),
  PRIMARY KEY (release_id, taxon_id, scope_code, year, week48)
);

-- Arrival and departure: first and last week the share reaches half its seasonal peak
CREATE TABLE phenology (
  release_id TEXT, taxon_id TEXT, scope_code TEXT,
  arrive_doy SMALLINT, arrive_sd_days SMALLINT, peak_week SMALLINT,
  depart_doy SMALLINT, depart_sd_days SMALLINT,
  years_used SMALLINT, confidence TEXT,
  model_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok', 'limited', 'too_few', 'not_applicable')),
  PRIMARY KEY (release_id, taxon_id, scope_code)
);

-- Notes on a phenology row; its status is the phenology row's
CREATE TABLE phenology_flag (
  release_id TEXT, taxon_id TEXT, scope_code TEXT, flag TEXT,
  model_version TEXT NOT NULL,
  PRIMARY KEY (release_id, taxon_id, scope_code, flag)
);

-- State status: which species occur in each state, computed from records
CREATE TABLE state_species (
  release_id TEXT, taxon_id TEXT, scope_code TEXT,
  occurrence TEXT CHECK (occurrence IN ('regular', 'irregular', 'vagrant', 'historical', 'uncertain')),
  n_records INTEGER, n_lists INTEGER,
  first_year SMALLINT, last_year SMALLINT,
  model_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok', 'limited', 'too_few', 'not_applicable')),
  PRIMARY KEY (release_id, taxon_id, scope_code)
);

-- Arrival shift: the trend in arrival week across the years that pass the minimum sample
CREATE TABLE arrival_shift (
  release_id TEXT, taxon_id TEXT, scope_code TEXT,
  year_from SMALLINT, year_to SMALLINT, n_years SMALLINT,
  days_per_decade DOUBLE,              -- negative: arriving earlier
  days_per_decade_lo DOUBLE, days_per_decade_hi DOUBLE,  -- 95% interval
  model_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok', 'limited', 'too_few', 'not_applicable')),
  PRIMARY KEY (release_id, taxon_id, scope_code)
);

-- Two homes: share by cell in winter and in summer, with breeding evidence
CREATE TABLE range_season (
  release_id TEXT, taxon_id TEXT, cell25 TEXT,
  season TEXT CHECK (season IN ('winter', 'summer')),
  n_lists INTEGER, n_hits INTEGER, freq DOUBLE,
  n_breeding INTEGER,                  -- outings with a breeding code
  model_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok', 'limited', 'too_few', 'not_applicable')),
  PRIMARY KEY (release_id, taxon_id, cell25, season)
);

-- District calendar: species present in each district each month
CREATE TABLE district_month (
  release_id TEXT, scope_code TEXT, taxon_id TEXT, month SMALLINT,
  n_lists INTEGER, n_hits INTEGER, freq DOUBLE,
  best_month BOOLEAN,                  -- one of the species' best months in the district
  model_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok', 'limited', 'too_few', 'not_applicable')),
  PRIMARY KEY (release_id, scope_code, taxon_id, month)
);

-- Gatherings: the largest counts and the passage hotspots, shared copies counted once.
-- Place and week only, never a checklist: raw records are not published.
CREATE TABLE gathering (
  release_id TEXT, taxon_id TEXT,
  kind TEXT CHECK (kind IN ('max_count', 'hotspot')),
  rank SMALLINT,                       -- 1 = largest
  how_many INTEGER,                    -- the count, or the hotspot's summed peak
  scope_code TEXT, cell25 TEXT, year SMALLINT, week48 SMALLINT,
  model_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok', 'limited', 'too_few', 'not_applicable')),
  PRIMARY KEY (release_id, taxon_id, kind, rank)
);

-- Coverage gaps: rate-usable outings per district and season
CREATE TABLE coverage (
  release_id TEXT, scope_code TEXT, season TEXT,  -- seasons named by the feature's rules
  n_years SMALLINT, n_rate INTEGER, n_all INTEGER,
  model_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok', 'limited', 'too_few', 'not_applicable')),
  PRIMARY KEY (release_id, scope_code, season)
);

-- This year vs normal: the current year's weekly share against the normal range
CREATE TABLE year_vs_normal (
  release_id TEXT, taxon_id TEXT, scope_code TEXT, year SMALLINT, week48 SMALLINT,
  n_lists INTEGER, n_hits INTEGER, freq DOUBLE,
  normal_lo DOUBLE, normal_mid DOUBLE, normal_hi DOUBLE,  -- normal window, e.g. 2016-2025
  model_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok', 'limited', 'too_few', 'not_applicable')),
  PRIMARY KEY (release_id, taxon_id, scope_code, year, week48)
);

-- ---- Bookkeeping

-- One row per feature build; a feature reruns only if its version or input fingerprint changed
CREATE TABLE feature_run (
  feature           TEXT,              -- 'phenology', registry name
  version           TEXT NOT NULL,     -- the feature's model_version
  release_id        TEXT,
  input_fingerprint TEXT,              -- hash of the cube and the feature's rules
  n_rows            BIGINT,
  started_at        TIMESTAMP,
  finished_at       TIMESTAMP,
  status            TEXT NOT NULL CHECK (status IN ('running', 'ok', 'failed', 'skipped')),
  PRIMARY KEY (feature, release_id, started_at)
);
