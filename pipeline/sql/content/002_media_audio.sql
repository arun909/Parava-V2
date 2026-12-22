-- Where and when a recording (or photo) was made, for the credit line on species pages
ALTER TABLE media ADD COLUMN place TEXT;          -- 'Sikkim, India'
ALTER TABLE media ADD COLUMN recorded_on TEXT;    -- '2019-04-12', as the source gives it
