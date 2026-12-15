-- Optional. Run separately in staging first, outside a transaction block.
-- The app uses the same OR expression and orders its cursor pages by id.
-- Only index the operator candidates. Projection still validates the evidence.
-- Check pg_index.indisvalid and the actual PostgREST plan before rollout.
-- If interrupted, inspect and drop any invalid index before retrying.
-- Rollback (also standalone): DROP INDEX CONCURRENTLY public.announcements_bse_operator_id_idx;
CREATE INDEX CONCURRENTLY IF NOT EXISTS announcements_bse_operator_id_idx
ON public.announcements (id)
WHERE data->>'symbol' = 'BSE'
   OR data->>'companyName' = 'BSE Limited'
   OR data->>'companyName' = 'BSE Ltd';
