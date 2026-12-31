-- Append to the disposable scale fixture after the 100,000 letters have been inserted.
INSERT INTO users(tenant_id,uid,name,email,role_code)
 SELECT id,'second-'||id,'QA','second-'||id||'@example.org','SUPER_ADMIN' FROM tenants;
INSERT INTO numbering_rules(tenant_id,name,category,format_template,scope_type,reset_period,effective_date)
 SELECT id,'QA','OUTGOING','{SEQ}/{DEPT}/{TYPE}/{ROMAN_MONTH}/{YEAR}','DEPT_AND_TYPE','YEARLY','2026-01-01'
 FROM tenants WHERE id>1;
