-- Migration routes: the monthly centre of a species' range, from GBIF's map API.
-- `week48` holds the middle week of the month (days 15-21) the centre was computed for.
ALTER TABLE route_week ADD COLUMN n_records INTEGER;  -- records inside the flyway window
ALTER TABLE route_week ADD COLUMN n_bins INTEGER;     -- 1.4 degree squares that counted
ALTER TABLE route_week ADD COLUMN release_id TEXT;    -- 'gbif-map-2026-11-25'
