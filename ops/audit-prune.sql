-- Trusted database owner only. Keep the boundary and every newer event.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';
SET LOCAL row_security = off;
DELETE FROM public.audit_logs
WHERE created_at < (CURRENT_TIMESTAMP - INTERVAL '3 months')::timestamp;
COMMIT;
