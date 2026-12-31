-- Disposable fixture only. Check the planner under the same RLS role as the API.
BEGIN;
SET LOCAL ROLE nosurat_runtime;
SET LOCAL nosurat.tenant_id = '1';
EXPLAIN (ANALYZE, BUFFERS, TIMING OFF)
SELECT * FROM letters WHERE letter_date BETWEEN '2026-01-01' AND '2026-12-31'
ORDER BY letter_date DESC, id DESC LIMIT 10;
EXPLAIN (ANALYZE, BUFFERS, TIMING OFF)
SELECT substring(letter_date,6,2), department_id, letter_type_id, status, category, count(*)
FROM letters WHERE letter_date BETWEEN '2026-01-01' AND '2026-12-31'
GROUP BY 1,2,3,4,5;
EXPLAIN (ANALYZE, BUFFERS, TIMING OFF)
SELECT id FROM letters WHERE official_number ILIKE '%Agenda 99%' OR external_original_number ILIKE '%Agenda 99%'
OR letter_code ILIKE '%Agenda 99%' OR subject ILIKE '%Agenda 99%' OR sender ILIKE '%Agenda 99%'
OR recipient ILIKE '%Agenda 99%' OR destination ILIKE '%Agenda 99%';
ROLLBACK;
