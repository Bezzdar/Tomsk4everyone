-- Apply before deploying the updated API; safe to run again.
BEGIN;
ALTER TABLE public.articles ADD COLUMN IF NOT EXISTS latitude DOUBLE PRECISION;
ALTER TABLE public.articles ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION;
ALTER TABLE public.articles DROP CONSTRAINT IF EXISTS articles_coordinates_check;
ALTER TABLE public.articles ADD CONSTRAINT articles_coordinates_check CHECK (
    (latitude IS NULL AND longitude IS NULL) OR
    (latitude IS NOT NULL AND longitude IS NOT NULL AND
     latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180)
);
COMMIT;
