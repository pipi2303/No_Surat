import { termStatus } from '../lib/subscriptionTerm.ts';
import { rolePermissions, actions, actionKeys } from '../lib/roleAccess.ts';
import { evaluate, readPolicy, type Features } from '../lib/plans.ts';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Pool, PoolClient } from 'pg';

type Tenant = { id: number; slug: string; features: Features };
const context = new AsyncLocalStorage<Tenant>();
export const withTenant = <T>(tenant: Tenant, fn: () => T) => context.run(tenant, fn);
export function currentTenant() {
  const tenant = context.getStore();
  if (!tenant) throw new Error('Konteks perusahaan wajib tersedia.');
  return tenant;
}

export async function resolveTenant(pool: Pool, slug: string): Promise<Tenant | undefined> {
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(slug)) return;
  const { rows } = await pool.query(`
    SELECT t.id,t.slug,f.policy,f.reports,f.audit_trail
    FROM tenants t LEFT JOIN tenant_features f ON f.tenant_id=t.id
    WHERE t.slug=$1 AND t.active`, [slug]);
  const row = rows[0];
  if (row && row.slug !== 'main' && termStatus(row.policy?.term) === 'expired') return;
  if (row) return { id: row.id, slug: row.slug, features: evaluate(readPolicy(row)).enabled };
}

// Transaction-local settings cannot survive a rollback or return to the pool.
export async function restrictClient(client: PoolClient) {
  const { id } = currentTenant();
  // Serialize suspension with in-flight business transactions, including login.
  const active = await client.query(`SELECT set_config('nosurat.tenant_id', id::text, true)
    FROM tenants WHERE id=$1 AND active FOR SHARE`, [id]);
  if (!active.rowCount) throw new Error('Perusahaan tidak aktif.');
  await client.query('SET LOCAL ROLE nosurat_runtime');
}

const tables = ['users','login_sessions','user_roles','departments','letter_types',
  'letter_classifications','numbering_rules','numbering_counters','letters','letter_requests',
  'letter_attachments','audit_logs','company_settings'];
const tenantKey = "nullif(current_setting('nosurat.tenant_id',true),'')::int";

export async function migrateTenancy(pool: Pool) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT pg_advisory_xact_lock(hashtext('nosurat:tenancy:v1'))");
    await c.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='nosurat_runtime') THEN
          CREATE ROLE nosurat_runtime NOLOGIN NOINHERIT NOBYPASSRLS;
        END IF;
        IF EXISTS (SELECT FROM pg_roles WHERE rolname='nosurat_runtime'
          AND (rolsuper OR rolbypassrls OR rolcanlogin OR rolinherit OR rolcreaterole OR rolcreatedb OR rolreplication)) THEN
          RAISE EXCEPTION 'Unsafe nosurat_runtime role';
        END IF;
        IF NOT pg_has_role(current_user,'nosurat_runtime','MEMBER') THEN
          GRANT nosurat_runtime TO CURRENT_USER;
        END IF;
      END $$;
      CREATE TABLE IF NOT EXISTS tenants (
        id serial PRIMARY KEY, slug text NOT NULL UNIQUE CHECK(slug ~ '^[a-z0-9][a-z0-9-]{0,47}$'),
        active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS tenant_migrations(version integer PRIMARY KEY);
    `);
    if (!(await c.query('SELECT 1 FROM tenant_migrations WHERE version=1')).rowCount) {
      await c.query("INSERT INTO tenants(slug) VALUES ('main')");
      for (const table of tables) {
        await c.query(`
          ALTER TABLE ${table} ADD COLUMN tenant_id integer NOT NULL DEFAULT 1 REFERENCES tenants(id);
          ALTER TABLE ${table} ALTER COLUMN tenant_id SET DEFAULT ${tenantKey};
          ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;
          CREATE POLICY company_scope ON ${table}
            USING (tenant_id = ${tenantKey}) WITH CHECK (tenant_id = ${tenantKey});
          CREATE INDEX ${table}_tenant_idx ON ${table}(tenant_id);
        `);
      }
      for (const [table, column] of [['users','email'],['departments','code'],['letter_types','code'],
        ['letter_classifications','code'],['letters','letter_code'],['letters','official_number'],
        ['numbering_counters','counter_key']]) {
        await c.query(`ALTER TABLE ${table}
          DROP CONSTRAINT IF EXISTS ${table}_${column}_key,
          DROP CONSTRAINT IF EXISTS ${table}_${column}_unique,
          ADD UNIQUE(tenant_id,${column})`);
      }
      await c.query(`
        ALTER TABLE letter_requests DROP CONSTRAINT letter_requests_pkey, ADD PRIMARY KEY(tenant_id,request_id);
        ALTER TABLE company_settings ADD UNIQUE(tenant_id);
        ALTER TABLE users ADD UNIQUE(tenant_id,uid);
        ALTER TABLE login_sessions ADD FOREIGN KEY(tenant_id,uid) REFERENCES users(tenant_id,uid) ON DELETE CASCADE;
        CREATE VIEW tenant_memberships WITH (security_invoker=true) AS
          SELECT tenant_id,uid,email,role_code,department_id,is_active FROM users;
        CREATE INDEX tenant_letters_date ON letters(tenant_id,letter_date);
        CREATE INDEX tenant_audit_date ON audit_logs(tenant_id,created_at DESC);
      `);
      for (const parent of ['letters','users','departments','letter_types','letter_classifications','numbering_rules']) {
        await c.query(`ALTER TABLE ${parent} ADD UNIQUE(tenant_id,id)`);
      }
      for (const [child, field, parent] of [
        ['user_roles','user_id','users'], ['users','department_id','departments'],
        ['letters','department_id','departments'], ['letters','letter_type_id','letter_types'],
        ['letters','classification_id','letter_classifications'], ['letters','numbering_rule_id','numbering_rules'],
        ['letter_requests','letter_id','letters'], ['letter_attachments','letter_id','letters'],
      ]) {
        await c.query(`ALTER TABLE ${child} ADD FOREIGN KEY(tenant_id,${field}) REFERENCES ${parent}(tenant_id,id)`);
      }
      await c.query('INSERT INTO tenant_migrations VALUES (1)');
    }
    if (!(await c.query('SELECT 1 FROM tenant_migrations WHERE version=2')).rowCount) {
      // Only the control plane can manage entitlements. Missing overrides keep
      // all existing functionality. Audit writes never depend on these flags.
      await c.query(`
        CREATE TABLE tenant_features (
          tenant_id integer PRIMARY KEY REFERENCES tenants(id),
          reports boolean NOT NULL DEFAULT true,
          audit_trail boolean NOT NULL DEFAULT true
        );
        ALTER TABLE tenant_features ENABLE ROW LEVEL SECURITY;
        ALTER TABLE numbering_counters ADD FOREIGN KEY(tenant_id,rule_id)
          REFERENCES numbering_rules(tenant_id,id) NOT VALID;
        INSERT INTO tenant_migrations VALUES (2);
      `);
    }
    if (!(await c.query('SELECT 1 FROM tenant_migrations WHERE version=3')).rowCount) {
      await c.query(`
        ALTER TABLE tenant_features ADD COLUMN policy jsonb,
          ADD COLUMN revision integer NOT NULL DEFAULT 0;
        CREATE POLICY read_own_features ON tenant_features FOR SELECT USING (tenant_id = ${tenantKey});
        CREATE INDEX tenant_registration_usage ON audit_logs(tenant_id,created_at)
          WHERE action='REGISTER_LETTER';
        INSERT INTO tenant_migrations VALUES (3);
      `);
    }
    if (!(await c.query('SELECT 1 FROM tenant_migrations WHERE version=4')).rowCount) {
      await c.query(`
        ALTER TABLE tenants ADD COLUMN status_version int NOT NULL DEFAULT 0;
        ALTER TABLE users ADD COLUMN revoked_before timestamptz;
        CREATE TABLE admin_invitations (
          tenant_id integer NOT NULL REFERENCES tenants(id) DEFAULT ${tenantKey},
          email text NOT NULL, name text NOT NULL, token_hash text NOT NULL UNIQUE,
          expires_at timestamptz NOT NULL, PRIMARY KEY (tenant_id,email)
        );
        ALTER TABLE admin_invitations ENABLE ROW LEVEL SECURITY;
        CREATE POLICY company_scope ON admin_invitations
          USING (tenant_id = ${tenantKey}) WITH CHECK (tenant_id = ${tenantKey});
        INSERT INTO tenant_migrations VALUES (4);
      `);
    }
    if (!(await c.query('SELECT 1 FROM tenant_migrations WHERE version=5')).rowCount) {
      await c.query(`
        ALTER TABLE admin_invitations ADD COLUMN invitation_id uuid NOT NULL DEFAULT gen_random_uuid();
        INSERT INTO tenant_migrations VALUES (5);
      `);
    }
    if (!(await c.query('SELECT 1 FROM tenant_migrations WHERE version=6')).rowCount) {
      await c.query(`
        CREATE TABLE password_resets (
          tenant_id integer NOT NULL REFERENCES tenants(id) DEFAULT ${tenantKey},
          uid text NOT NULL, email text NOT NULL, token_hash text NOT NULL UNIQUE,
          expires_at timestamptz NOT NULL, PRIMARY KEY (tenant_id,uid),
          FOREIGN KEY (tenant_id,uid) REFERENCES users(tenant_id,uid) ON DELETE CASCADE
        );
        ALTER TABLE password_resets ENABLE ROW LEVEL SECURITY;
        CREATE POLICY company_scope ON password_resets
          USING (tenant_id = ${tenantKey}) WITH CHECK (tenant_id = ${tenantKey});
        INSERT INTO tenant_migrations VALUES (6);
      `);
    }
    if (!(await c.query('SELECT 1 FROM tenant_migrations WHERE version=7')).rowCount) {
      for (const [code, name, module, allowed] of rolePermissions) {
        await c.query(`INSERT INTO permissions(code,name,module,role_codes) VALUES ($1,$2,$3,$4)
          ON CONFLICT(code) DO UPDATE SET name=excluded.name, module=excluded.module, role_codes=excluded.role_codes`,
          [code,name,module,JSON.stringify(allowed)]);
      }
      await c.query("UPDATE roles SET description='Baca arsip publik dan internal, laporan dan ringkasan audit.' WHERE code='AUDITOR'");
      await c.query('INSERT INTO tenant_migrations VALUES (7)');
    }
    if (!(await c.query('SELECT 1 FROM tenant_migrations WHERE version=8')).rowCount) {
      await c.query(`
        CREATE TABLE custom_roles (
          tenant_id integer NOT NULL DEFAULT ${tenantKey} REFERENCES tenants(id),
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL,
          base text NOT NULL CHECK(base IN ('STAFF','AUDITOR','ADMIN_GA_HRD')),
          grants jsonb NOT NULL CHECK(jsonb_typeof(grants)='array'),
          revision integer NOT NULL DEFAULT 1, UNIQUE(tenant_id,id,base)
        );
        CREATE UNIQUE INDEX custom_role_name ON custom_roles(tenant_id,lower(name));
        ALTER TABLE custom_roles ENABLE ROW LEVEL SECURITY;
        CREATE POLICY company_scope ON custom_roles
          USING (tenant_id = ${tenantKey}) WITH CHECK (tenant_id = ${tenantKey});
        ALTER TABLE users ADD COLUMN custom_role_id uuid,
          ADD FOREIGN KEY(tenant_id,custom_role_id,role_code) REFERENCES custom_roles(tenant_id,id,base);
        CREATE INDEX users_custom_role ON users(tenant_id,custom_role_id);
        INSERT INTO tenant_migrations VALUES (8);
      `);
      for (const key of actionKeys) {
        const [name, allowed] = actions[key];
        await c.query(`INSERT INTO permissions(code,name,module,role_codes) VALUES ($1,$2,$3,$4)
          ON CONFLICT(code) DO UPDATE SET name=excluded.name, role_codes=excluded.role_codes`,
          [key,name,'Hak akses',JSON.stringify(allowed)]);
      }
    }
    if (!(await c.query('SELECT 1 FROM tenant_migrations WHERE version=9')).rowCount) {
      await c.query(`
        CREATE TABLE account_mfa (
          tenant_id integer NOT NULL REFERENCES tenants(id) DEFAULT ${tenantKey},
          uid text NOT NULL, encrypted_secret text NOT NULL, recovery_hashes jsonb NOT NULL,
          last_step bigint NOT NULL, failures integer NOT NULL DEFAULT 0, blocked_until timestamptz,
          PRIMARY KEY(tenant_id,uid), FOREIGN KEY(tenant_id,uid) REFERENCES users(tenant_id,uid) ON DELETE CASCADE
        );
        ALTER TABLE account_mfa ENABLE ROW LEVEL SECURITY;
        CREATE POLICY company_scope ON account_mfa
          USING (tenant_id = ${tenantKey}) WITH CHECK (tenant_id = ${tenantKey});
        ALTER TABLE login_sessions ADD COLUMN session_id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
          ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
          ADD COLUMN last_seen timestamptz NOT NULL DEFAULT now(),
          ADD COLUMN provider text NOT NULL DEFAULT 'password',
          ADD COLUMN device text NOT NULL DEFAULT '',
          ADD COLUMN verified boolean NOT NULL DEFAULT false;
        CREATE INDEX session_account ON login_sessions(tenant_id, uid);
        INSERT INTO tenant_migrations VALUES(9);
      `);
    }
    if (!(await c.query('SELECT 1 FROM tenant_migrations WHERE version=10')).rowCount) {
      // Only aggregate business data is readable outside an explicit tenant context.
      await c.query(`
        CREATE VIEW platform_summary WITH (security_barrier=true) AS
      SELECT t.id,t.slug,t.active,t.status_version,c.company_name,c.company_code,
        f.policy,f.reports,f.audit_trail,u.members,u.admins,d.departments,r.registrations,s.bytes,i.pending,i.expired
      FROM tenants t JOIN company_settings c ON c.tenant_id=t.id
      LEFT JOIN tenant_features f ON f.tenant_id=t.id
      LEFT JOIN (SELECT tenant_id,count(*) members,
        count(*) FILTER (WHERE role_code='SUPER_ADMIN' AND NOT is_demo) admins
        FROM users WHERE is_active GROUP BY tenant_id) u ON u.tenant_id=t.id
      LEFT JOIN (SELECT tenant_id,count(*) departments FROM departments WHERE is_active GROUP BY tenant_id) d ON d.tenant_id=t.id
      LEFT JOIN (SELECT tenant_id,count(*) registrations FROM audit_logs WHERE action='REGISTER_LETTER'
        AND created_at >= (date_trunc('month',now() AT TIME ZONE 'Asia/Jakarta') AT TIME ZONE 'Asia/Jakarta')::timestamp
        GROUP BY tenant_id) r ON r.tenant_id=t.id
      LEFT JOIN (SELECT tenant_id,sum(file_size) bytes FROM letter_attachments GROUP BY tenant_id) s ON s.tenant_id=t.id
      LEFT JOIN (SELECT tenant_id,count(*) FILTER (WHERE expires_at>now()) pending,
        count(*) FILTER (WHERE expires_at<=now()) expired FROM admin_invitations GROUP BY tenant_id) i ON i.tenant_id=t.id
        ;
        CREATE POLICY platform_plans ON tenant_features
          USING (current_user='nosurat_web') WITH CHECK (current_user='nosurat_web');
        INSERT INTO tenant_migrations VALUES (10);
      `);
    }
    // Reapply grants after a restore with --no-privileges.
    const sequences = tables.filter(t => !['login_sessions','letter_requests'].includes(t))
      .map(t => t + '_id_seq');
    await c.query(`
      GRANT USAGE ON SCHEMA public TO nosurat_runtime;
      GRANT SELECT ON roles,permissions,tenant_memberships,tenant_features TO nosurat_runtime;
      GRANT SELECT,INSERT,UPDATE,DELETE ON account_mfa,custom_roles,password_resets,admin_invitations,${tables.join(',')} TO nosurat_runtime;
      REVOKE UPDATE,DELETE ON audit_logs FROM nosurat_runtime;
      GRANT USAGE ON SEQUENCE ${sequences.join(',')} TO nosurat_runtime;
    `);
    await c.query('SET LOCAL ROLE nosurat_runtime');
    const unsafe = await c.query('SELECT t FROM unnest($1::text[]) t WHERE NOT row_security_active(t)', [tables.concat('tenant_features','admin_invitations','password_resets','custom_roles','account_mfa')]);
    if (unsafe.rowCount) throw new Error('Isolasi tenant tidak aktif.');
    await c.query('COMMIT');
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally { c.release(); }
}
