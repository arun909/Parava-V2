-- state_species (feature 'state_species'): columns the feature needs beyond 004's table.
-- To become a numbered migration in pipeline/sql/derived/ at integration.
-- The words are read from years recorded and the share of outings over a recent window; these
-- keep what each word was read from, so the site can say "recorded in 8 of the last 10 years".
ALTER TABLE state_species ADD COLUMN year_from SMALLINT;      -- recent window, first year (relOct-2026: 2016)
ALTER TABLE state_species ADD COLUMN year_to SMALLINT;        -- recent window, last full year (2025)
ALTER TABLE state_species ADD COLUMN years_total SMALLINT;    -- distinct years with a record since 2000
ALTER TABLE state_species ADD COLUMN years_recorded SMALLINT; -- distinct years with a record in the window
ALTER TABLE state_species ADD COLUMN years_judged SMALLINT;   -- watched years in the window plus recorded unwatched ones
ALTER TABLE state_species ADD COLUMN freq DOUBLE;             -- share of the window's rate-usable outings in the state reporting it
