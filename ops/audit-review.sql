-- Run with psql -v days=... as the trusted database owner. No record contents are returned.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL statement_timeout = '30s';
SELECT :'days'::integer > 0 AS valid_days \gset
\if :valid_days
  SELECT t.slug, count(a.id) AS entries,
         min(a.created_at)::timestamptz AT TIME ZONE 'Asia/Jakarta' AS oldest_wib,
         count(*) FILTER (WHERE a.created_at < (now() - make_interval(days => :'days'::int))::timestamp) AS review_entries,
         count(*) FILTER (WHERE a.action IN ('LOGIN_FAILED','MFA_FAILED')
           AND a.created_at >= (now()-interval '24 hours')::timestamp) AS auth_failures_24h
  FROM tenants t LEFT JOIN audit_logs a ON a.tenant_id=t.id
  GROUP BY t.id,t.slug ORDER BY review_entries DESC,t.slug;
\else
  DO $$ BEGIN RAISE EXCEPTION 'days must be a positive integer'; END $$;
\endif
ROLLBACK;
