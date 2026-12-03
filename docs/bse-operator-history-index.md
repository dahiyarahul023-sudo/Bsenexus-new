# BSE Ltd history lookup

This is an optional staging experiment. The app works with the existing schema. No migration runs on merge.

BSE Ltd trades on NSE and has no BSE scrip code in this product. Mapping it to 540025 would mix in Advanced Enzyme. The operator reader checks the exact filing identity and NSE PDF after selecting candidates. Keep that check.

The existing ID index can order rows, but the planner can still inspect unrelated JSON documents to find candidates. A partial index can keep only the matching IDs in order. The predicate mirrors the PostgREST filter in readBseOperatorAnnouncements. It does not grant access or copy the document body.

## Stage and measure

Use a representative copy. Check free disk and write load first. Compare the first and subsequent ID pages with the same data and role. Record IDs, total after verification, buffer reads, duration and statement timeouts. First capture the plan below without the extra index. Run the build as a standalone statement outside any transaction or migration runner. Concurrent builds can still consume CPU and disk.

```sql
CREATE INDEX CONCURRENTLY announcements_bse_operator_id_v1
ON public.announcements (id)
WHERE (data->>'symbol' = 'BSE'
    OR data->>'companyName' = 'BSE Limited'
    OR data->>'companyName' = 'BSE Ltd');
```

Check validity and repeat the query on staging. Also check the actual application request with PostgREST so parameterization, row policies and projection match production.

```sql
SELECT indisvalid, pg_size_pretty(pg_relation_size(indexrelid)) AS bytes_pretty
FROM pg_index
WHERE indexrelid = to_regclass('public.announcements_bse_operator_id_v1');

EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM public.announcements
WHERE (data->>'symbol' = 'BSE'
    OR data->>'companyName' = 'BSE Limited'
    OR data->>'companyName' = 'BSE Ltd')
ORDER BY id ASC LIMIT 500;
```

Promote separately only if the actual route uses the index, identities and totals match, and ingestion write time and latency remain acceptable. A generic prepared plan may miss a partial index. In that case investigate a fixed predicate in a narrow read function before any promotion. Recheck a normal trading window. Never increase the statement timeout as a substitute for measuring reads.

If a build fails, check for an invalid index before retrying. To undo this experiment, after verifying ownership run the following standalone statement. No filing or user row needs to change.

```sql
DROP INDEX CONCURRENTLY IF EXISTS public.announcements_bse_operator_id_v1;
```
