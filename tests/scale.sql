-- Only run by the disposable PostgreSQL fixture.
INSERT INTO tenants(slug) SELECT 'qa-'||i FROM generate_series(2,100) i;
INSERT INTO users(tenant_id,uid,name,email,role_code)
 SELECT id,'qa-'||id,'QA','qa-'||id||'@example.org','SUPER_ADMIN' FROM tenants WHERE id>1;
INSERT INTO departments(tenant_id,code,name,description)
 SELECT id,'HRD','HRD','QA' FROM tenants WHERE id>1;
INSERT INTO letter_types(tenant_id,code,name,description,allowed_categories)
 SELECT id,'BA','BA','QA','OUTGOING,INCOMING,INTERNAL' FROM tenants WHERE id>1;
INSERT INTO letter_classifications(tenant_id,code,name,description,confidentiality_level)
 SELECT id,'QA','QA','QA','PUBLIC' FROM tenants WHERE id>1;
INSERT INTO letters(tenant_id,letter_code,category,status,official_number,department_id,letter_type_id,
 classification_id,letter_date,registration_date,subject,sender,recipient,destination,summary,created_by_uid,created_by_name)
SELECT u.tenant_id,'REG-'||n, (ARRAY['OUTGOING','INCOMING','INTERNAL'])[1+n%3],
 CASE WHEN n%10=0 THEN 'DRAFT' WHEN n%10=1 THEN 'CANCELLED' ELSE 'REGISTERED' END,
 CASE WHEN n%10<>0 THEN 'QA/'||n END,d.id,t.id,c.id,
 (date '2026-01-01'+(n%365))::text,'2026-12-31','Agenda '||n,'Sender','Recipient','Office',repeat('Summary ',20),u.uid,u.name
FROM users u JOIN departments d USING(tenant_id) JOIN letter_types t USING(tenant_id)
JOIN (SELECT tenant_id,min(id) id FROM letter_classifications GROUP BY tenant_id) c USING(tenant_id)
CROSS JOIN generate_series(1,1000) n WHERE d.code='HRD' AND t.code='BA';
ANALYZE;
