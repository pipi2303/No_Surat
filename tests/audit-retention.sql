-- Use an empty disposable database only.
\set ON_ERROR_STOP on
CREATE TABLE public.audit_logs (tenant_id int, created_at timestamp);
INSERT INTO public.audit_logs VALUES
 (1, now() - interval '3 months 1 day'),
 (2, now() - interval '4 months'),
 (1, now() - interval '3 months' + interval '1 hour'),
 (2, now());
\ir ../ops/audit-prune.sql
DO $$ BEGIN
  IF (SELECT count(*) FROM public.audit_logs) <> 2 OR
     (SELECT count(DISTINCT tenant_id) FROM public.audit_logs) <> 2 THEN
    RAISE EXCEPTION 'Retention mismatch';
  END IF;
END $$;
