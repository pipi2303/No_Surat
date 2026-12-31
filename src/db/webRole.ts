import type { Pool } from 'pg';

// Only the separate migration process receives the owner credentials.
export async function provisionWebRole(pool: Pool, password: string) {
  if (password.length < 24 || password === process.env.SQL_PASSWORD || password.includes('\0'))
    throw new Error('SQL_WEB_PASSWORD harus unik dan minimal 24 karakter.');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('nosurat:web-role'))");
    await client.query(`
      DO $$ BEGIN
        IF current_user IN ('nosurat_web','nosurat_runtime') THEN RAISE EXCEPTION 'Invalid migration user'; END IF;
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='nosurat_web') THEN
          CREATE ROLE nosurat_web LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
          COMMENT ON ROLE nosurat_web IS 'No Surat web v1';
        END IF;
        IF EXISTS (SELECT FROM pg_roles WHERE rolname='nosurat_web'
          AND (rolsuper OR rolbypassrls OR rolinherit OR rolcreaterole OR rolcreatedb OR rolreplication OR NOT rolcanlogin
               OR shobj_description(oid,'pg_authid') IS DISTINCT FROM 'No Surat web v1')) THEN
          RAISE EXCEPTION 'Unsafe or unrelated web role';
        END IF;
      END $$;
      GRANT nosurat_runtime TO nosurat_web;
      GRANT USAGE ON SCHEMA public TO nosurat_web;
      GRANT SELECT ON tenants,tenant_features,platform_summary,tenant_migrations TO nosurat_web;
      GRANT INSERT(slug),UPDATE(active,status_version) ON tenants TO nosurat_web;
      GRANT USAGE ON SEQUENCE tenants_id_seq TO nosurat_web;
      GRANT INSERT,UPDATE ON tenant_features TO nosurat_web;
      SET LOCAL password_encryption = 'scram-sha-256';
    `);
    const { rows } = await client.query("SELECT format('ALTER ROLE nosurat_web PASSWORD %L',$1::text) AS ddl",[password]);
    await client.query(rows[0].ddl);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function verifyWebRole(pool: Pool) {
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const check=await client.query(`
      SELECT current_user='nosurat_web' AND session_user=current_user
        AND (SELECT max(version) FROM tenant_migrations)=10
        AND NOT EXISTS (SELECT FROM pg_roles WHERE rolname IN ('nosurat_web','nosurat_runtime')
          AND (rolsuper OR rolbypassrls OR rolinherit OR rolcreaterole OR rolcreatedb OR rolreplication))
        AND NOT EXISTS (SELECT FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member
          WHERE r.rolname IN ('nosurat_web','nosurat_runtime') AND m.roleid <> 'nosurat_runtime'::regrole)
        AND NOT has_table_privilege('audit_logs','INSERT,UPDATE,DELETE,TRUNCATE')
        AND NOT has_any_column_privilege('audit_logs','UPDATE')
        AND NOT has_table_privilege('nosurat_runtime','audit_logs','UPDATE,DELETE,TRUNCATE')
        AND NOT has_any_column_privilege('nosurat_runtime','audit_logs','UPDATE')
        AND has_table_privilege('nosurat_runtime','audit_logs','INSERT')
        AND NOT has_schema_privilege('public','CREATE')
        AND NOT has_table_privilege('users','SELECT')
        AND NOT has_table_privilege('account_mfa','SELECT')
        AND NOT has_table_privilege('login_sessions','SELECT')
        AND NOT has_table_privilege('letters','SELECT') AS ok`);
    if (!check.rows[0]?.ok) throw new Error('Unsafe database role or schema version');
    await client.query('SET LOCAL ROLE nosurat_runtime');
    const scope=await client.query(`SELECT bool_and(row_security_active(t)) AS ok FROM unnest(ARRAY[
      'users','letters','letter_attachments','audit_logs','login_sessions','password_resets','account_mfa',
      'tenant_features','custom_roles','admin_invitations','departments','letter_types','letter_classifications',
      'numbering_rules','numbering_counters','letter_requests','user_roles','company_settings']) t`);
    if (!scope.rows[0]?.ok) throw new Error('Tenant isolation is not active');
  } finally {
    try {await client.query('ROLLBACK')} finally {client.release()}
  }
}
