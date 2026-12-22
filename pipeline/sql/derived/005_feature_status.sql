-- eBird data plan, Phase 4 (docs/Parava — eBird data plan.md, "Status on every result" and
-- "Commands"). The runner's tables:
--   feature_status  one row per release, species-level feature and active species (decided 2026-12-15)
--   feature_run     gains rules_hash, so a rerun can tell a rules change from an input change
--   pipeline_run    gains the columns an ebd:refresh needs (one row per refresh)
--   ebd_publish     what was published or rolled back, newest row live
--
-- The status columns 004 put on the feature tables stay: there they only tell 'ok' from
-- 'limited' (a result at a coarse level). Feature tables hold only 'ok' and 'limited' rows; the
-- runner's checks fail a refresh that writes 'too_few' or 'not_applicable' into one. DuckDB
-- can't narrow a CHECK in place, and the tables would have to be rebuilt to do it.

-- Every species-level feature writes a status for every active species, result or not:
--   ok              passed the thresholds; the feature's table has the result
--   limited         passed only at a coarse level (state, not district); the table has it
--   too_few         below the thresholds; reason says what was short (e.g. '42 outings < 100')
--   not_applicable  the feature doesn't fit the species (e.g. arrival for a resident)
-- The completeness check fails a refresh when an active species has no row for a feature.
CREATE TABLE feature_status (
  release_id    TEXT,
  feature       TEXT,                  -- registry name (pipeline/src/features/index.ts)
  taxon_id      TEXT,
  status        TEXT NOT NULL CHECK (status IN ('ok', 'limited', 'too_few', 'not_applicable')),
  reason        TEXT,                  -- short, plain words; NULL for 'ok'
  model_version TEXT NOT NULL,         -- the feature's version when the row was written
  PRIMARY KEY (release_id, feature, taxon_id)
);

-- Hash of the feature's rules object; input_fingerprint covers its inputs and dependencies
ALTER TABLE feature_run ADD COLUMN rules_hash TEXT;

-- pipeline_run (001) was sketched for the GBIF build; an ebd:refresh adds these
ALTER TABLE pipeline_run ADD COLUMN kind TEXT;          -- 'ebd-refresh'
ALTER TABLE pipeline_run ADD COLUMN release_id TEXT;
ALTER TABLE pipeline_run ADD COLUMN only_feature TEXT;  -- set for --only
ALTER TABLE pipeline_run ADD COLUMN status TEXT;        -- 'running', 'ok', 'failed' (checks failed or a step threw)
ALTER TABLE pipeline_run ADD COLUMN report_file TEXT;   -- pipeline/.data/ebd-reports/<release>.md

-- L4: each ebd:publish and ebd:rollback; the newest row is what the site has
CREATE TABLE ebd_publish (
  release_id   TEXT,
  published_at TIMESTAMP,
  action       TEXT NOT NULL CHECK (action IN ('publish', 'rollback')),
  n_files      INTEGER NOT NULL,
  PRIMARY KEY (release_id, published_at)
);
