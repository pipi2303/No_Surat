-- Only read the disposable fixture after all client requests finish.
WITH issued AS (
  SELECT tenant_id, id, official_number, sequence_number,
    row_number() OVER (PARTITION BY tenant_id ORDER BY sequence_number) AS expected
  FROM letters WHERE subject='Capacity test' AND status='REGISTERED'
)
SELECT count(*),count(DISTINCT (i.tenant_id,i.official_number)),count(DISTINCT i.id),
  count(*) FILTER (WHERE i.sequence_number=i.expected AND i.official_number IS NOT NULL)
FROM issued i JOIN letter_requests r ON r.tenant_id=i.tenant_id AND r.letter_id=i.id
JOIN audit_logs a ON a.tenant_id=i.tenant_id AND a.entity_id=i.id::text
  AND a.entity_type='LETTER' AND a.action='REGISTER_LETTER';
