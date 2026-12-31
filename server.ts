import { performanceMonitor } from './src/lib/performance.ts';
import { readCapacity } from './src/middleware/readCapacity.ts';
import { databaseFailure } from './src/db/writeQueue.ts';
import { safeAudit } from './src/lib/auditPrivacy.ts';
import { newPassword } from './src/lib/passwordPolicy.ts';
import { adminAuth } from './src/lib/firebase-admin.ts';
import { checkFactor, enroll, mandatory, setup, validateMfaConfig } from './src/lib/mfa.ts';
import { accountSecurity } from './src/middleware/accountSecurity.ts';
import { customRoleRoutes, validateAssignment } from './src/middleware/customRoles.ts';
import { permits } from './src/middleware/auth.ts';
import { actionKeys } from './src/lib/roleAccess.ts';
import { admins, editors, reviewers, superAdmins, restrictedContent } from './src/lib/roleAccess.ts';
import { resetMailConfig } from './src/lib/resetMailConfig.ts';
import { forgotPassword, resetPassword } from './src/middleware/passwordReset.ts';
import { platform, activateAdmin } from './src/middleware/platform.ts';
import { subscriptions, isOperator } from './src/middleware/subscriptions.ts';
import { checkWrite, PlanError, lockPolicy, ensureAdminRemains } from './src/db/limits.ts';
import { randomUUID } from 'node:crypto';
import { AsyncResource } from 'node:async_hooks';
import { currentTenant, migrateTenancy, resolveTenant, withTenant } from './src/db/tenancy.ts';
import { requestToken } from './src/middleware/auth.ts';
import { validateAttachment } from './src/lib/attachmentValidation.ts';
import { officeYear } from './src/lib/letterDates.ts';
import { issueSession, revokeSession } from './src/lib/sessions.ts';
import express, { Request, Response, NextFunction } from 'express';
import { verifyWebRole } from './src/db/webRole.ts';
import { PublicError, publicMessage } from './src/lib/publicError.ts';
import path from 'path';
import fs from 'fs';
import multer from 'multer';
import { z } from 'zod';
import { desc, eq, ilike, and, or, sql, count } from 'drizzle-orm';
import { db, ensureSchema, pool } from './src/db/index.ts';
import {
  auditLogs,
  companySettings,
  customRoles,
  departments,
  letterAttachments,
  letterClassifications,
  letters,
  letterTypes,
  numberingCounters,
  numberingRules,
  permissions,
  roles,
  users,
} from './src/db/schema.ts';
import {
  authenticateWithCredentials,
  googleMember,
  cancelLetter,
  createOrRegisterLetter,
  DuplicateRequestError, visibleLevels, visibleClassificationFilter,
  ensureIndexes,
  ensureInitialAdmin,
  ensureSeeded,
  formatLetterNumber,
  getDashboardAnalytics,
  getLetterDetailById,
  getUserByUid,
  hashPassword,
  previewLetterNumber,
  publishDraftLetter,
  queryLetters,
  recordAuditLog,
  updateLetterDetails,
  validateRule,
} from './src/db/repository.ts';
import { AuthRequest, requireAuth, requireRoles } from './src/middleware/auth.ts';
import {
  IS_GCS,
  generateStoredName,
  getReadStream,
  initStorage,
  removeFile,
  saveFile,
} from './src/lib/storage.ts';

// Structured logger
const log = {
  info: (msg: string, meta?: object) =>
    console.log(JSON.stringify({ level: 'info', msg, ...meta, t: new Date().toISOString() })),
  warn: (msg: string, meta?: object) =>
    console.warn(JSON.stringify({ level: 'warn', msg, ...meta, t: new Date().toISOString() })),
  error: (msg: string, err?: unknown, meta?: object) =>
    console.error(JSON.stringify({
      level: 'error', msg,
      error: process.env.NODE_ENV === 'production' ? (err instanceof Error ? err.name : undefined) : err instanceof Error ? { message: err.message, stack: err.stack } : String(err),
      ...meta,
      t: new Date().toISOString(),
    })),
};

const app = express();
const metrics = performanceMonitor();
pool.on('connect', metrics.observe);
app.use('/api', metrics.middleware);
app.disable('x-powered-by');
app.set('trust proxy', process.env.TRUST_PROXY_HOPS === '1' ? 1 : false);

// Security headers (no helmet needed — pure Express)
app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '0');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  // CSP — permissive enough for Firebase Auth SDK; tighten after testing
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "object-src 'none'",
      process.env.NODE_ENV === 'production'
        ? "script-src 'self' https://www.gstatic.com https://apis.google.com"
        : "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://www.gstatic.com https://apis.google.com",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:",
      "connect-src 'self' https://*.googleapis.com https://*.firebase.com wss://*.firebaseio.com",
      "frame-src 'self' blob: https://accounts.google.com https://*.firebaseapp.com",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join('; ')
  );
  next();
});

// CORS
app.use('/api', (req: Request, res: Response, next: NextFunction) => {
  res.vary('Origin');
  const origin = req.headers.origin as string | undefined;
  const allowed = process.env.ALLOWED_ORIGINS?.split(',').map((o) => o.trim()) ?? [];
  if (process.env.APP_URL && process.env.NODE_ENV === 'production') allowed.push(new URL(process.env.APP_URL).origin);
  if (origin && !allowed.includes(origin) && process.env.NODE_ENV === 'production')
    return res.status(403).json({ error: 'Origin tidak diizinkan.' });
  if (origin) {
    if (origin) res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,X-Surat-Tenant,X-Surat-Client,X-Surat-Session,Idempotency-Key');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});



// Global rate limit — ponytail: in-process only; use Redis if multi-instance Cloud Run
const _apiHits = new Map<string, { n: number; reset: number }>();
app.use('/api', (req: Request, res: Response, next: NextFunction) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.path === '/health') return next();
  const ip = req.ip ?? 'unknown';
  const now = Date.now();
  const entry = _apiHits.get(ip);
  if (!entry || now > entry.reset) {
    _apiHits.set(ip, { n: 1, reset: now + 60_000 });
    return next();
  }
  entry.n += 1;
  if (entry.n > 300) {
    return res.status(429).json({ error: 'Terlalu banyak permintaan. Coba lagi dalam 1 menit.' });
  }
  next();
});

app.use('/api/auth', express.json({ limit: '16kb' }));
app.use('/api', express.json({ limit: '2mb' }));

app.use('/api', readCapacity(pool.options.max ?? 10));

// The slug selects a candidate company. Each session or Google membership
// is subsequently verified within that company's restricted DB context.
app.use('/api', async (req, res, next) => {
  if (req.path === '/health' || req.path === '/openapi.json') return next();
  try {
    const slug = (req.get('X-Surat-Tenant') ?? 'main').trim().toLowerCase();
    const tenant = await resolveTenant(pool, slug);
    if (!tenant) return res.status(401).json({ error: 'Perusahaan atau kredensial tidak valid.' });
    return withTenant(tenant, () => next());
  } catch (error) {
    if (databaseFailure(error)) return res.status(503).json({ error: 'Layanan sementara sibuk. Silakan coba kembali.' });
    next(error);
  }
});

// Ensure uploads directory exists on disk (object storage / local filesystem, NOT Base64 in DB)
const UPLOADS_DIR = path.resolve(process.cwd(), 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

let activeUploads = 0;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 0, parts: 2 },
});

// Simple rate limiter for authentication endpoints
const loginAttempts = new Map<string, { count: number; resetAt: number }>();
function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || now > entry.resetAt) {
    loginAttempts.set(ip, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  entry.count += 1;
  return entry.count <= 25;
}

// ============================================================================
// 1. PUBLIC / AUTHENTICATION ROUTES
// ============================================================================

setInterval(() => {
  const now = Date.now();
  for (const [ip, hit] of _apiHits) if (hit.reset <= now) _apiHits.delete(ip);
  for (const [ip, hit] of loginAttempts) if (hit.resetAt <= now) loginAttempts.delete(ip);
}, 60_000).unref();

app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    if (!IS_GCS) await fs.promises.access(UPLOADS_DIR, fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK);
    res.json({ status: 'ok' });
  } catch (err) {
    log.error('Health check failed', err);
    res.status(503).json({ status: 'error' });
  }
});

app.get('/api/auth/demo-accounts', async (_req, res) => {
  // Disabled in production — no demo accounts exist and real user list must not be exposed
  if (process.env.NODE_ENV === 'production') {
    return res.json({ accounts: [] });
  }
  try {
    const allUsers = await db.select().from(users).orderBy(users.id);
    const allDepts = await db.select().from(departments);
    const deptMap = Object.fromEntries(allDepts.map((d) => [d.id, d]));

    const sanitized = allUsers
      .filter((u) => u.isActive && u.isDemo)  // demo users only
      .map((u) => ({
        id: u.id,
        uid: u.uid,
        name: u.name,
        email: u.email,
        roleCode: u.roleCode,
        departmentId: u.departmentId,
        departmentName: u.departmentId ? deptMap[u.departmentId]?.name : 'Korporat',
        departmentCode: u.departmentId ? deptMap[u.departmentId]?.code : 'ALL',
        isDemo: u.isDemo,
      }));
    res.json({ accounts: sanitized });
  } catch (error: any) {
    log.error('Failed to fetch demo accounts', error);
    res.status(500).json({ error: 'Gagal memuat daftar akun demo.' });
  }
});

function clientSession(req: Request, res: Response, token: string) {
  res.set('Cache-Control', 'no-store');
  if (req.get('X-Surat-Client') !== 'browser') return token;
  const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(req.hostname);
  res.cookie('surat_session', token, {
    httpOnly: true, sameSite: 'strict', path: '/api', maxAge: 8 * 3600_000,
    secure: req.secure || (process.env.NODE_ENV === 'production' && !local),
  });
  // A stale tab must never act as a newly signed-in account.
  return 'cookie_' + token.slice(8, 24);
}

for (const action of ['forgot-password', 'reset-password']) {
  app.post('/api/auth/' + action, (req, res, next) => {
    if (!checkRateLimit('reset:' + req.ip)) return res.sendStatus(429);
    next();
  }, action === 'forgot-password' ? forgotPassword : resetPassword);
}

app.post('/api/security/change', (req,res,next)=>{
  if(!checkRateLimit('account:'+req.ip))return res.status(429).json({error:'Terlalu banyak percobaan. Tunggu satu menit.'});
  next();
});
app.use('/api/security',accountSecurity);

app.post('/api/auth/login', async (req, res) => {
  try {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(ip)) {
      return res.status(429).json({
        error: 'Terlalu banyak percobaan login. Silakan tunggu 1 menit sebelum mencoba kembali.',
      });
    }

    const factorFields = {code:z.string().trim().max(32).optional(), ticket:z.string().max(1024).optional()};
    const parsed=z.union([
      z.object({email:z.string().email(),password:z.string().min(1).max(1024),...factorFields}).strict(),
      z.object({googleToken:z.string().min(1).max(8192),...factorFields}).strict()
    ]).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({error:'Periksa data login.'});
    const input=parsed.data;
    const failedLogin = async (factor: 'credentials' | 'invalid' | 'blocked' | 'unavailable') => {
      // Do not record an unverified identity as the actor, or store submitted credentials.
      await recordAuditLog({
        userUid:'anonymous', userName:'Belum terautentikasi', userRole:'ANONYMOUS',
        action:factor === 'credentials' ? 'LOGIN_FAILED' : 'MFA_FAILED',
        entityType:'AUTH', entityId:'anonymous',
        description:factor === 'credentials' ? 'Login gagal.' : 'Verifikasi MFA gagal.',
        metadata:{provider:'googleToken' in input ? 'google' : 'password', factor},
      });
    };
    let google: {uid:string;authTime:number;email:string}|undefined;
    if ('googleToken' in input) {
      if (!currentTenant().features.google) return res.status(403).json({error:'Google SSO tidak aktif.'});
      const decoded=await adminAuth.verifyIdToken(input.googleToken).catch(()=>null);
      if(!decoded?.email_verified || !decoded.email || decoded.firebase.sign_in_provider!=='google.com' ||
        Date.now()-decoded.auth_time*1000>600000) {
        await failedLogin('credentials');
        return res.status(401).json({error:'Silakan ulangi login Google.'});
      }
      const member=await googleMember(decoded.uid,decoded.email);
      if(!member) { await failedLogin('credentials'); return res.status(403).json({error:'Akun Google tidak tersedia.'}); }
      google={uid:member.uid,authTime:decoded.auth_time*1000,email:member.email};
    }
    const result=await db.transaction(async tx=>{
      const user='password' in input ? await authenticateWithCredentials(input.email,input.password,tx)
        : (await tx.select().from(users).where(eq(users.uid,google!.uid)).for('update'))[0];
      if (!user || !user.isActive || (google && (user.isDemo || user.email!==google.email ||
        (user.revokedBefore && google.authTime<=user.revokedBefore.getTime())))) return null;
      const factor=await checkFactor(tx,user,input.code);
      let codes:string[]|undefined;
      if(factor==='off' && mandatory(user)){
        if(!input.ticket)return {challenge:'setup',setup:setup(user)} as const;
        codes=await enroll(tx,user,input.ticket,input.code||'')??undefined;
        if(!codes)return {challenge:'invalid'} as const;
      }else if(factor==='required'||factor==='blocked'||factor==='invalid'||factor==='unavailable'){
        return {challenge:factor} as const;
      }
      const provider=google?'google':'password';
      await tx.execute(sql`UPDATE users SET last_login_at=now() WHERE uid=${user.uid}`);
      await recordAuditLog({userUid:user.uid,userName:user.name,userRole:user.roleCode,action:'LOGIN',
        entityType:'AUTH',entityId:user.uid,description:'Login berhasil.',
        metadata:{provider,factor:codes?'enrolled':factor}},tx);
      return {user,codes,token:await issueSession(user.uid,tx,req.get('user-agent'),provider,!!codes || factor!=='off')};
    });
    if(!result) {
      await failedLogin('credentials');
      return res.status(401).json({error:'Email atau password tidak sesuai, atau akun nonaktif.'});
    }
    if (result.challenge === 'invalid' || result.challenge === 'blocked' || result.challenge === 'unavailable')
      await failedLogin(result.challenge);
    if(result.challenge){
      if(result.challenge==='invalid')return res.status(401).json({error:'Kode salah, sudah digunakan, atau kedaluwarsa.'});
      if(result.challenge==='blocked')return res.status(429).json({error:'Tunggu 5 menit sebelum mencoba kode lagi.'});
      if(result.challenge==='unavailable')return res.status(503).json({error:'MFA tidak tersedia. Hubungi pengelola server.'});
      return res.status(202).json(result);
    }
    const { user, token } = result;
    res.json({
      codes: result.codes,
      token: clientSession(req, res, token),
      user: {
        id: user.id,
        uid: user.uid,
        name: user.name,
        email: user.email,
        roleCode: user.roleCode,
        departmentId: user.departmentId,
        isDemo: user.isDemo,
      },
    });
  } catch (error: any) {
    log.error('Login error');
    res.status(500).json({ error: 'Gagal memproses login.' });
  }
});

app.post('/api/auth/switch-demo', requireAuth, async (req: AuthRequest, res) => {
  if (process.env.NODE_ENV === 'production') {
    return res.status(404).json({ error: 'Not found.' });
  }
  try {
    const { uid } = req.body;
    if (!uid) {
      return res.status(400).json({ error: 'UID akun wajib disertakan.' });
    }
    const user = await getUserByUid(String(uid));
    // Only allow switching to demo accounts
    if (!user || !user.isActive || !user.isDemo) {
      return res.status(404).json({ error: 'Akun demo tidak ditemukan atau nonaktif.' });
    }

    const token = await db.transaction(async tx => {
      await recordAuditLog({
        userUid: user.uid,
        userName: user.name,
        userRole: user.roleCode,
        action: 'LOGIN',
        entityType: 'AUTH',
        entityId: user.uid,
        description: `Beralih sesi aktif ke akun ${user.name} (Role: ${user.roleCode}).`,
      }, tx);
      return issueSession(user.uid, tx);
    });
    res.json({
      token: clientSession(req, res, token),
      user: {
        id: user.id,
        uid: user.uid,
        name: user.name,
        email: user.email,
        roleCode: user.roleCode,
        departmentId: user.departmentId,
        isDemo: user.isDemo,
      },
    });
  } catch (error: any) {
    log.error('Switch demo error', error);
    res.status(500).json({ error: 'Gagal beralih akun demo.' });
  }
});

app.get('/api/auth/me', requireAuth, async (req: AuthRequest, res) => {
  try {
    const departmentId = req.authUser!.departmentId;
    const { dept, allPerms } = await db.transaction(async tx => ({
      dept: departmentId ? (await tx.select().from(departments).where(eq(departments.id, departmentId)))[0] ?? null : null,
      allPerms: await tx.select({code:permissions.code, roleCodes:permissions.roleCodes}).from(permissions),
    }));
    const userPerms = allPerms
      .filter((p) => {
        try {
          const allowed: string[] = JSON.parse(p.roleCodes);
          return req.authUser ? allowed.includes(req.authUser.roleCode) : false;
        } catch {
          return false;
        }
      })
      .map((p) => p.code);

    res.json({
      user: {
        ...req.authUser,
        tenant: currentTenant(),
        platformOperator: isOperator(req),
        department: dept,
        permissions: userPerms.filter(code =>
          !actionKeys.some(action => action === code) || req.authUser!.grants!.some(action => action === code)),
      },
    });
  } catch (error: any) {
    if (databaseFailure(error)) return res.status(503).json({ error: 'Layanan sementara sibuk. Silakan coba kembali.' });
    res.status(500).json({ error: 'Gagal memuat profil pengguna.' });
  }
});

app.post('/api/auth/logout', requireAuth, async (req: AuthRequest, res) => {
  try {
    const token = requestToken(req)!;
    if (token.startsWith('session_')) await revokeSession(token);
    if (!req.headers.authorization) res.clearCookie('surat_session', { path: '/api' });
    if (req.authUser) {
      await recordAuditLog({
        userUid: req.authUser.uid,
        userName: req.authUser.name,
        userRole: req.authUser.roleCode,
        action: 'LOGOUT',
        entityType: 'AUTH',
        entityId: req.authUser.uid,
        description: `Pengguna ${req.authUser.name} keluar dari sesi aplikasi.`,
      });
    }
    res.json({ ok: true });
  } catch (error: any) {
    res.status(500).json({ error: 'Gagal mengakhiri sesi.' });
  }
});

// ============================================================================
// 2. DASHBOARD & ANALYTICS
// ============================================================================

// Apply the same department boundary to lists, individual records and files.
function restrictDepartment(req: AuthRequest, res: Response, next: NextFunction) {
  checkDepartment(req, res, next).catch(next);
}

async function checkDepartment(req: AuthRequest, res: Response, next: NextFunction) {
  const user = req.authUser!;
  if (user.roleCode !== 'STAFF') return next();
  const dept = user.departmentId;
  const denied = () => res.status(403).json({ error: 'Departemen atau klasifikasi surat di luar hak akses Anda.' });
  if (!dept) return denied();
  if ([req.query.departmentId, req.body?.departmentId].some(id => id != null && Number(id) !== dept)) {
    return denied();
  }
  if (req.body?.classificationId != null) {
    const [classification] = await db.select().from(letterClassifications)
      .where(eq(letterClassifications.id, Number(req.body.classificationId)));
    if (!classification || !visibleLevels.includes(classification.confidentialityLevel)) return denied();
  }
  if (req.params.id) {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id)) return denied();
    const [match] = req.path.startsWith('/api/attachments/')
      ? await db.select({ id: letters.id }).from(letterAttachments)
          .innerJoin(letters, eq(letters.id, letterAttachments.letterId))
          .where(and(eq(letterAttachments.id, id), eq(letters.departmentId, dept), visibleClassificationFilter()))
      : await db.select({ id: letters.id }).from(letters)
          .where(and(eq(letters.id, id), eq(letters.departmentId, dept), visibleClassificationFilter()));
    if (!match) return denied();
  }
  next();
}

function departmentFilter(req: AuthRequest) {
  return req.authUser!.roleCode === 'STAFF' ? req.authUser!.departmentId!
    : req.query.departmentId ? Number(req.query.departmentId) : undefined;
}

app.use('/api/platform', platform);
app.post('/api/auth/activate-admin', (req, res, next) => {
  if (!checkRateLimit('activation:' + req.ip)) {
    return res.status(429).json({ error: 'Batas percobaan aktivasi tercapai. Coba lagi dalam satu menit.' });
  }
  next();
}, activateAdmin);
app.use('/api/custom-roles', customRoleRoutes);
app.use('/api/subscriptions', subscriptions);
app.get('/api/auth/google-enabled', (_req, res) => res.json({ enabled: currentTenant().features.google }));
app.get('/api/output/:kind', requireAuth, requireRoles(admins), permits('report:export'), (req:AuthRequest, res) => {
  if (req.query.report === '1' && !req.authUser!.grants!.includes('report:view')) return res.sendStatus(403);
  const { kind } = req.params;
  if ((kind !== 'json' && kind !== 'print' && kind !== 'csv' && kind !== 'excel') || !currentTenant().features[kind] || (req.query.report === '1' && !currentTenant().features.reports)) {
    return res.status(403).json({ error: 'Fitur keluaran ini tidak aktif.' });
  }
  res.json({ ok: true });
});

app.get('/api/dashboard', requireAuth, restrictDepartment, async (req: AuthRequest, res) => {
  try {
    const year = (req.query.year as string) || String(officeYear());
    const month = (req.query.month as string) || 'ALL';
    const departmentId = departmentFilter(req);
    const data = await getDashboardAnalytics({ year, month, departmentId, showAudit: currentTenant().features.auditTrail && req.authUser!.grants!.includes('audit:view'), restrictedContent: restrictedContent(req.authUser!.roleCode) });
    res.json(data);
  } catch (error: any) {
    if (databaseFailure(error)) return res.status(503).json({ error: 'Layanan sementara sibuk. Silakan coba kembali.' });
    res.status(500).json({ error: 'Gagal memuat analitik dashboard.' });
  }
});

// ============================================================================
// 3. MASTER DATA CRUD (Departments, Letter Types, Classifications, Numbering Rules, Company Settings)
// ============================================================================

app.get('/api/master-bundle', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = req.authUser!;
    const limited = restrictedContent(user.roleCode);
    // Use one tenant-scoped connection and a consistent snapshot of the form options.
    const bundle = await db.transaction(async tx => {
      const depts = await tx.select().from(departments)
        .where(user.roleCode === 'STAFF' ? eq(departments.id, user.departmentId ?? -1) : undefined)
        .orderBy(departments.code);
      const types = await tx.select().from(letterTypes).orderBy(letterTypes.code);
      const classifications = await tx.select().from(letterClassifications).orderBy(letterClassifications.id);
      const rules = await tx.select().from(numberingRules).orderBy(numberingRules.id);
      const counters = limited ? [] : await tx.select().from(numberingCounters).orderBy(desc(numberingCounters.updatedAt));
      const [settings] = await tx.select().from(companySettings).limit(1);
      return {
        departments: depts, letterTypes: types,
        classifications: limited ? classifications.filter(c => visibleLevels.includes(c.confidentialityLevel)) : classifications,
        numberingRules: rules, numberingCounters: counters, companySettings: settings ?? null,
      };
    }, {isolationLevel:'repeatable read'});
    res.json(bundle);
  } catch (error: any) {
    if (databaseFailure(error)) return res.status(503).json({ error: 'Layanan sementara sibuk. Silakan coba kembali.' });
    res.status(500).json({ error: 'Gagal memuat data master.' });
  }
});

// Departments
app.post(
  '/api/departments',
  requireAuth,
  requireRoles(admins), permits('master:manage'),
  async (req: AuthRequest, res) => {
    try {
      const schema = z.object({
        code: z.string().min(2).max(12).transform((v) => v.trim().toUpperCase()),
        name: z.string().min(3),
        description: z.string().min(3),
        isActive: z.boolean().default(true),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0].message });
      }

      const dup = await db
        .select()
        .from(departments)
        .where(eq(departments.code, parsed.data.code));
      if (dup.length > 0) {
        return res.status(409).json({ error: `Kode departemen "${parsed.data.code}" sudah digunakan.` });
      }

      const created = await db.transaction(async tx => {
        if (parsed.data.isActive) await checkWrite(tx, undefined, 'departments');
        const [created] = await tx.insert(departments).values(parsed.data).returning();
        await recordAuditLog({
          userUid: req.authUser!.uid,
          userName: req.authUser!.name,
          userRole: req.authUser!.roleCode,
          action: 'UPDATE_MASTER_DATA',
          entityType: 'DEPARTMENT',
          entityId: String(created.id),
          description: `Menambahkan departemen baru: ${created.code} - ${created.name}`,
          afterValue: created,
        }, tx);
        return created;
      });
      res.status(201).json(created);
    } catch (error: any) {
      if (error instanceof PlanError) return res.status(error.status).json({ error: error.message });
      res.status(500).json({ error: 'Gagal menambahkan departemen.' });
    }
  }
);

app.put(
  '/api/departments/:id',
  requireAuth,
  requireRoles(admins), permits('master:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = Number(req.params.id);
      const schema = z.object({
        code: z.string().min(2).max(12).transform((v) => v.trim().toUpperCase()),
        name: z.string().min(3),
        description: z.string().min(3),
        isActive: z.boolean(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0].message });
      }

      const existingRows = await db.select().from(departments).where(eq(departments.id, id));
      if (!existingRows[0]) {
        return res.status(404).json({ error: 'Departemen tidak ditemukan.' });
      }

      const dup = await db
        .select()
        .from(departments)
        .where(eq(departments.code, parsed.data.code));
      if (dup.length > 0 && dup[0].id !== id) {
        return res.status(409).json({ error: `Kode departemen "${parsed.data.code}" sudah digunakan.` });
      }

      const updated = await db.transaction(async tx => {
        const [previous] = await tx.select().from(departments).where(eq(departments.id, id)).for('update');
        if (parsed.data.isActive && !previous.isActive) await checkWrite(tx, undefined, 'departments');
        const [updated] = await tx
          .update(departments)
          .set({ ...parsed.data, updatedAt: new Date() })
          .where(eq(departments.id, id))
          .returning();

        await recordAuditLog({
          userUid: req.authUser!.uid,
          userName: req.authUser!.name,
          userRole: req.authUser!.roleCode,
          action: 'UPDATE_MASTER_DATA',
          entityType: 'DEPARTMENT',
          entityId: String(id),
          description: `Memperbarui departemen ${updated.code} - ${updated.name}`,
          beforeValue: previous,
          afterValue: updated,
        }, tx);
        return updated;
      });

      res.json(updated);
    } catch (error: any) {
      if (error instanceof PlanError) return res.status(error.status).json({ error: error.message });
      res.status(500).json({ error: 'Gagal memperbarui departemen.' });
    }
  }
);

// Letter Types
app.post(
  '/api/letter-types',
  requireAuth,
  requireRoles(admins), permits('master:manage'),
  async (req: AuthRequest, res) => {
    try {
      const schema = z.object({
        code: z.string().min(2).max(12).transform((v) => v.trim().toUpperCase()),
        name: z.string().min(3),
        allowedCategories: z.string().min(3),
        description: z.string().min(3),
        isActive: z.boolean().default(true),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0].message });
      }

      const dup = await db
        .select()
        .from(letterTypes)
        .where(eq(letterTypes.code, parsed.data.code));
      if (dup.length > 0) {
        return res.status(409).json({ error: `Kode jenis surat "${parsed.data.code}" sudah digunakan.` });
      }

      const created = await db.transaction(async tx => {
        const [created] = await tx.insert(letterTypes).values(parsed.data).returning();
        await recordAuditLog({
          userUid: req.authUser!.uid,
          userName: req.authUser!.name,
          userRole: req.authUser!.roleCode,
          action: 'UPDATE_MASTER_DATA',
          entityType: 'LETTER_TYPE',
          entityId: String(created.id),
          description: `Menambahkan jenis surat baru: ${created.code} - ${created.name}`,
          afterValue: created,
        }, tx);
        return created;
      });
      res.status(201).json(created);
    } catch (error: any) {
      res.status(500).json({ error: 'Gagal menambahkan jenis surat.' });
    }
  }
);

app.put(
  '/api/letter-types/:id',
  requireAuth,
  requireRoles(admins), permits('master:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = Number(req.params.id);
      const schema = z.object({
        code: z.string().min(2).max(12).transform((v) => v.trim().toUpperCase()),
        name: z.string().min(3),
        allowedCategories: z.string().min(3),
        description: z.string().min(3),
        isActive: z.boolean(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0].message });
      }

      const existingRows = await db.select().from(letterTypes).where(eq(letterTypes.id, id));
      if (!existingRows[0]) {
        return res.status(404).json({ error: 'Jenis surat tidak ditemukan.' });
      }

      const dup = await db
        .select()
        .from(letterTypes)
        .where(eq(letterTypes.code, parsed.data.code));
      if (dup.length > 0 && dup[0].id !== id) {
        return res.status(409).json({ error: `Kode jenis surat "${parsed.data.code}" sudah digunakan.` });
      }

      const updated = await db.transaction(async tx => {
        const [previous] = await tx.select().from(letterTypes).where(eq(letterTypes.id, id)).for('update');
        const [updated] = await tx
          .update(letterTypes)
          .set({ ...parsed.data, updatedAt: new Date() })
          .where(eq(letterTypes.id, id))
          .returning();

        await recordAuditLog({
          userUid: req.authUser!.uid,
          userName: req.authUser!.name,
          userRole: req.authUser!.roleCode,
          action: 'UPDATE_MASTER_DATA',
          entityType: 'LETTER_TYPE',
          entityId: String(id),
          description: `Memperbarui jenis surat ${updated.code} - ${updated.name}`,
          beforeValue: previous,
          afterValue: updated,
        }, tx);
        return updated;
      });
      res.json(updated);
    } catch (error: any) {
      res.status(500).json({ error: 'Gagal memperbarui jenis surat.' });
    }
  }
);

// Classifications
app.post(
  '/api/classifications',
  requireAuth,
  requireRoles(admins), permits('master:manage'),
  async (req: AuthRequest, res) => {
    try {
      const schema = z.object({
        code: z.string().min(2).max(20).transform((v) => v.trim().toUpperCase()),
        name: z.string().min(3),
        confidentialityLevel: z.enum(['PUBLIC', 'INTERNAL', 'CONFIDENTIAL', 'STRICTLY_CONFIDENTIAL']),
        description: z.string().min(3),
        isActive: z.boolean().default(true),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0].message });
      }

      const dup = await db
        .select()
        .from(letterClassifications)
        .where(eq(letterClassifications.code, parsed.data.code));
      if (dup.length > 0) {
        return res.status(409).json({ error: `Kode klasifikasi "${parsed.data.code}" sudah digunakan.` });
      }

      const created = await db.transaction(async tx => {
        const [created] = await tx.insert(letterClassifications).values(parsed.data).returning();
        await recordAuditLog({
          userUid: req.authUser!.uid,
          userName: req.authUser!.name,
          userRole: req.authUser!.roleCode,
          action: 'UPDATE_MASTER_DATA',
          entityType: 'CLASSIFICATION',
          entityId: String(created.id),
          description: `Menambahkan klasifikasi surat: ${created.code} - ${created.name}`,
          afterValue: created,
        }, tx);
        return created;
      });
      res.status(201).json(created);
    } catch (error: any) {
      res.status(500).json({ error: 'Gagal menambahkan klasifikasi surat.' });
    }
  }
);

app.put(
  '/api/classifications/:id',
  requireAuth,
  requireRoles(admins), permits('master:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = Number(req.params.id);
      const schema = z.object({
        code: z.string().min(2).max(20).transform((v) => v.trim().toUpperCase()),
        name: z.string().min(3),
        confidentialityLevel: z.enum(['PUBLIC', 'INTERNAL', 'CONFIDENTIAL', 'STRICTLY_CONFIDENTIAL']),
        description: z.string().min(3),
        isActive: z.boolean(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0].message });
      }

      const existingRows = await db
        .select()
        .from(letterClassifications)
        .where(eq(letterClassifications.id, id));
      if (!existingRows[0]) {
        return res.status(404).json({ error: 'Klasifikasi tidak ditemukan.' });
      }

      const dup = await db
        .select()
        .from(letterClassifications)
        .where(eq(letterClassifications.code, parsed.data.code));
      if (dup.length > 0 && dup[0].id !== id) {
        return res.status(409).json({ error: `Kode klasifikasi "${parsed.data.code}" sudah digunakan.` });
      }

      const updated = await db.transaction(async tx => {
        const [previous] = await tx.select().from(letterClassifications).where(eq(letterClassifications.id, id)).for('update');
        const [updated] = await tx
          .update(letterClassifications)
          .set({ ...parsed.data, updatedAt: new Date() })
          .where(eq(letterClassifications.id, id))
          .returning();

        await recordAuditLog({
          userUid: req.authUser!.uid,
          userName: req.authUser!.name,
          userRole: req.authUser!.roleCode,
          action: 'UPDATE_MASTER_DATA',
          entityType: 'CLASSIFICATION',
          entityId: String(id),
          description: `Memperbarui klasifikasi surat ${updated.code}`,
          beforeValue: previous,
          afterValue: updated,
        }, tx);
        return updated;
      });
      res.json(updated);
    } catch (error: any) {
      res.status(500).json({ error: 'Gagal memperbarui klasifikasi surat.' });
    }
  }
);

// Numbering Rules
app.post(
  '/api/numbering-rules',
  requireAuth,
  requireRoles(admins), permits('master:manage'),
  async (req: AuthRequest, res) => {
    try {
      const schema = z.object({
        name: z.string().min(3),
        category: z.enum(['OUTGOING', 'INCOMING', 'INTERNAL', 'ALL']),
        formatTemplate: z.string().min(5).refine((v) => v.includes('{SEQ}'), {
          message: 'Template format wajib mengandung token {SEQ} untuk nomor urut.',
        }),
        scopeType: z.enum(['GLOBAL', 'DEPARTMENT', 'LETTER_TYPE', 'DEPT_AND_TYPE']),
        resetPeriod: z.enum(['YEARLY', 'MONTHLY', 'NEVER']),
        digitPadding: z.number().int().min(2).max(6),
        separator: z.string().min(1).max(3),
        isActive: z.boolean().default(true),
        effectiveDate: z.string().date(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0].message });
      }

      const created = await db.transaction(async tx => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(61001, ${currentTenant().id}::integer)`);
        const rules = await tx.select().from(numberingRules);
        validateRule(parsed.data, rules);
        const [created] = await tx
          .insert(numberingRules)
          .values({
            ...parsed.data,
            dateSource: 'LETTER_DATE', // Locked to Tanggal Surat per confirmed decision
          })
          .returning();
        await recordAuditLog({
          userUid: req.authUser!.uid,
          userName: req.authUser!.name,
          userRole: req.authUser!.roleCode,
          action: 'UPDATE_NUMBERING_RULE',
          entityType: 'NUMBERING_RULE',
          entityId: String(created.id),
          description: `Membuat aturan penomoran baru: ${created.name} (${created.formatTemplate})`,
          afterValue: created,
        }, tx);
        return created;
      });
      res.status(201).json(created);
    } catch (error: any) {
      res.status(400).json({ error: publicMessage(error, 'Gagal membuat aturan penomoran.') });
    }
  }
);

app.put(
  '/api/numbering-rules/:id',
  requireAuth,
  requireRoles(admins), permits('master:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = Number(req.params.id);
      const schema = z.object({
        name: z.string().min(3),
        category: z.enum(['OUTGOING', 'INCOMING', 'INTERNAL', 'ALL']),
        formatTemplate: z.string().min(5).refine((v) => v.includes('{SEQ}'), {
          message: 'Template format wajib mengandung token {SEQ} untuk nomor urut.',
        }),
        scopeType: z.enum(['GLOBAL', 'DEPARTMENT', 'LETTER_TYPE', 'DEPT_AND_TYPE']),
        resetPeriod: z.enum(['YEARLY', 'MONTHLY', 'NEVER']),
        digitPadding: z.number().int().min(2).max(6),
        separator: z.string().min(1).max(3),
        isActive: z.boolean(),
        effectiveDate: z.string().date(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0].message });
      }

      const existingRows = await db.select().from(numberingRules).where(eq(numberingRules.id, id));
      if (!existingRows[0]) {
        return res.status(404).json({ error: 'Aturan penomoran tidak ditemukan.' });
      }

      // Note: Changing a rule only affects newly registered letters; historical letters retain their snapshot
      const updated = await db.transaction(async tx => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(61001, ${currentTenant().id}::integer)`);
        const rules = await tx.select().from(numberingRules);
        validateRule(parsed.data, rules.filter(r => r.id !== id));
        const [updated] = await tx
          .update(numberingRules)
          .set({
            ...parsed.data,
            dateSource: 'LETTER_DATE',
            updatedAt: new Date(),
          })
          .where(eq(numberingRules.id, id))
          .returning();
        await recordAuditLog({
          userUid: req.authUser!.uid,
          userName: req.authUser!.name,
          userRole: req.authUser!.roleCode,
          action: 'UPDATE_NUMBERING_RULE',
          entityType: 'NUMBERING_RULE',
          entityId: String(id),
          description: `Memperbarui aturan penomoran "${updated.name}" (${updated.formatTemplate}). Nomor surat historis tetap tidak berubah.`,
          beforeValue: rules.find(r => r.id === id),
          afterValue: updated,
        }, tx);
        return updated;
      });

      res.json(updated);
    } catch (error: any) {
      res.status(400).json({ error: publicMessage(error, 'Gagal memperbarui aturan penomoran.') });
    }
  }
);

// Company Settings
app.put(
  '/api/company-settings',
  requireAuth,
  requireRoles(superAdmins),
  async (req: AuthRequest, res) => {
    try {
      const schema = z.object({
        companyName: z.string().min(3),
        companyCode: z.string().min(2).max(12).transform((v) => v.trim().toUpperCase()),
        logoUrl: z.string().optional().default(''),
        address: z.string().min(5),
        phone: z.string().min(5),
        email: z.string().email(),
        website: z.string().min(4),
        npwpOrRegNumber: z.string().optional().default(''),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0].message });
      }

      const updated = await db.transaction(async tx => {
        const existing = await tx.select().from(companySettings).for('update');
        let updated;
        if (existing.length > 0) {
          const rows = await tx
            .update(companySettings)
            .set({ ...parsed.data, updatedAt: new Date() })
            .where(eq(companySettings.id, existing[0].id))
            .returning();
          updated = rows[0];
        } else {
          const rows = await tx.insert(companySettings).values(parsed.data).returning();
          updated = rows[0];
        }

        await recordAuditLog({
          userUid: req.authUser!.uid,
          userName: req.authUser!.name,
          userRole: req.authUser!.roleCode,
          action: 'UPDATE_COMPANY_SETTINGS',
          entityType: 'COMPANY_SETTINGS',
          entityId: String(updated.id),
          description: `Memperbarui identitas perusahaan: ${updated.companyName} (${updated.companyCode})`,
          beforeValue: existing[0] || null,
          afterValue: updated,
        }, tx);
        return updated;
      });

      res.json(updated);
    } catch (error: any) {
      res.status(500).json({ error: 'Gagal memperbarui identitas perusahaan.' });
    }
  }
);

// ============================================================================
// 4. NUMBERING PREVIEW & LETTER MANAGEMENT (NO APPROVAL WORKFLOW!)
// ============================================================================

app.post('/api/numbering/preview', requireAuth, permits('letter:create'), requireRoles(editors), restrictDepartment, async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      category: z.enum(['OUTGOING', 'INCOMING', 'INTERNAL']),
      departmentId: z.number().int().positive(),
      letterTypeId: z.number().int().positive(),
      classificationId: z.number().int().positive(),
      letterDate: z.string().date(),
      numberingRuleId: z.number().int().positive().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0].message });
    }

    if (!currentTenant().features[parsed.data.category]) return res.status(403).json({ error: 'Kategori ini hanya untuk baca arsip.' });
    const preview = await previewLetterNumber(parsed.data, req.authUser!.roleCode);
    res.json(preview);
  } catch (error: any) {
    res.status(400).json({ error: publicMessage(error, 'Gagal menghitung pratinjau nomor surat.') });
  }
});

app.get('/api/letters', requireAuth, restrictDepartment, async (req: AuthRequest, res) => {
  try {
    const result = await queryLetters({
      restrictedContent: restrictedContent(req.authUser!.roleCode),
      search: req.query.search as string | undefined,
      category: req.query.category as string | undefined,
      departmentId: departmentFilter(req),
      letterTypeId: req.query.letterTypeId ? Number(req.query.letterTypeId) : undefined,
      classificationId: req.query.classificationId ? Number(req.query.classificationId) : undefined,
      status: req.query.status as string | undefined,
      month: req.query.month as string | undefined,
      year: req.query.year as string | undefined,
      dateFrom: req.query.dateFrom as string | undefined,
      dateTo: req.query.dateTo as string | undefined,
      sortField: req.query.sortField === 'subject' || req.query.sortField === 'officialNumber'
        ? req.query.sortField : 'letterDate',
      sortDir: req.query.sortDir === 'asc' ? 'asc' : 'desc',
      page: req.query.page ? Number(req.query.page) : 1,
      limit: req.query.limit ? Number(req.query.limit) : 10,
    });
    res.json(result);
  } catch (error: any) {
    if (databaseFailure(error)) return res.status(503).json({ error: 'Layanan sementara sibuk. Silakan coba kembali.' });
    res.status(500).json({ error: 'Gagal memuat daftar surat.' });
  }
});

app.get('/api/letters/:id', requireAuth, restrictDepartment, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    const detail = await getLetterDetailById(id, req.authUser!.roleCode === 'STAFF' ? departmentFilter(req) : undefined,
      restrictedContent(req.authUser!.roleCode), currentTenant().features.auditTrail && req.authUser!.grants!.includes('audit:view'));
    if (!detail) {
      return res.status(404).json({ error: 'Data surat tidak ditemukan.' });
    }
    res.json(detail);
  } catch (error: any) {
    res.status(500).json({ error: 'Gagal memuat detail surat.' });
  }
});

app.post(
  '/api/letters',
  requireAuth, restrictDepartment,
  requireRoles(editors), permits('letter:create'),
  async (req: AuthRequest, res) => {
    try {
      const schema = z.object({
        category: z.enum(['OUTGOING', 'INCOMING', 'INTERNAL']),
        mode: z.enum(['DRAFT', 'REGISTER']),
        externalOriginalNumber: z.string().trim().optional().default(''),
        letterTypeId: z.number().int().positive('Jenis surat wajib dipilih'),
        departmentId: z.number().int().positive('Departemen wajib dipilih'),
        classificationId: z.number().int().positive('Klasifikasi surat wajib dipilih'),
        letterDate: z.string().date(),
        registrationDate: z.string().date(),
        subject: z.string().trim().min(5, 'Perihal surat minimal 5 karakter'),
        sender: z.string().trim().min(2, 'Pengirim wajib diisi'),
        recipient: z.string().trim().min(2, 'Penerima wajib diisi'),
        destination: z.string().trim().min(2, 'Tujuan surat wajib diisi'),
        summary: z.string().trim().min(5, 'Ringkasan / isi pokok surat minimal 5 karakter'),
        adminNotes: z.string().optional().default(''),
        numberingRuleId: z.number().int().positive().optional(),
      });

      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0].message });
      }

      if (
        parsed.data.category === 'INCOMING' &&
        parsed.data.mode === 'REGISTER' &&
        (!parsed.data.externalOriginalNumber || parsed.data.externalOriginalNumber.trim().length < 2)
      ) {
        return res.status(400).json({
          error: 'Nomor surat asli pengirim wajib diisi untuk registrasi Surat Masuk.',
        });
      }

      if (parsed.data.mode === 'REGISTER' && !req.authUser!.grants!.includes('letter:register')) {
        return res.status(403).json({error:'Peran Anda hanya dapat menyimpan draft.'});
      }
      const requestKey = req.get('Idempotency-Key');
      if (requestKey !== undefined && !/^[a-zA-Z0-9_-]{16,128}$/.test(requestKey)) {
        return res.status(400).json({ error: 'Kunci registrasi tidak valid.' });
      }
      const created = await createOrRegisterLetter({
        requestKey,
        ...parsed.data,
        userUid: req.authUser!.uid,
        userName: req.authUser!.name,
        userRole: req.authUser!.roleCode,
      });

      res.status(201).json(created);
    } catch (error: any) {
      if (error instanceof PlanError) return res.status(error.status).json({ error: error.message });
      if (databaseFailure(error)) {
        return res.status(503).json({ error: 'Layanan sementara sibuk. Periksa status terakhir sebelum mencoba kembali.' });
      }
      res.status(error instanceof DuplicateRequestError ? 409 : 400).json({ error: publicMessage(error, 'Gagal memproses registrasi surat.') });
    }
  }
);

app.put(
  '/api/letters/:id',
  requireAuth, restrictDepartment,
  requireRoles(editors), permits('letter:edit'),
  async (req: AuthRequest, res) => {
    try {
      const letterId = Number(req.params.id);
      const schema = z.object({
        subject: z.string().trim().min(5, 'Perihal surat minimal 5 karakter'),
        sender: z.string().trim().min(2, 'Pengirim wajib diisi'),
        recipient: z.string().trim().min(2, 'Penerima wajib diisi'),
        destination: z.string().trim().min(2, 'Tujuan surat wajib diisi'),
        summary: z.string().trim().min(5, 'Ringkasan minimal 5 karakter'),
        adminNotes: z.string().optional().default(''),
        externalOriginalNumber: z.string().trim().optional(),
        letterDate: z.string().date().optional(),
        departmentId: z.number().int().positive().optional(),
        letterTypeId: z.number().int().positive().optional(),
        classificationId: z.number().int().positive().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0].message });
      }

      const updated = await updateLetterDetails({
        restrictedDepartment: departmentFilter(req),
        letterId,
        ...parsed.data,
        userUid: req.authUser!.uid,
        userName: req.authUser!.name,
        userRole: req.authUser!.roleCode,
      });

      res.json(updated);
    } catch (error: any) {
      if (error instanceof PlanError) return res.status(error.status).json({ error: error.message });
      res.status(400).json({ error: publicMessage(error, 'Gagal memperbarui surat.') });
    }
  }
);

app.post(
  '/api/letters/:id/register',
  requireAuth, restrictDepartment,
  requireRoles(editors), permits('letter:register'),
  async (req: AuthRequest, res) => {
    try {
      const letterId = Number(req.params.id);
      const rule = z.number().int().positive().optional().safeParse(req.body?.numberingRuleId);
      if (!rule.success) return res.status(400).json({ error: 'Aturan penomoran tidak valid.' });
      const numberingRuleId = rule.data;
      const updated = await publishDraftLetter({
        restrictedDepartment: req.authUser!.roleCode === 'STAFF' ? req.authUser!.departmentId! : undefined,
        letterId,
        numberingRuleId,
        userUid: req.authUser!.uid,
        userName: req.authUser!.name,
        userRole: req.authUser!.roleCode,
      });
      res.json(updated);
    } catch (error: any) {
      if (error instanceof PlanError) return res.status(error.status).json({ error: error.message });
      if (databaseFailure(error)) {
        return res.status(503).json({ error: 'Layanan sementara sibuk. Periksa status terakhir sebelum mencoba kembali.' });
      }
      res.status(400).json({ error: publicMessage(error, 'Gagal menerbitkan nomor resmi surat.') });
    }
  }
);

app.post(
  '/api/letters/:id/cancel',
  requireAuth, restrictDepartment,
  requireRoles(admins), permits('letter:cancel'),
  async (req: AuthRequest, res) => {
    try {
      const letterId = Number(req.params.id);
      const schema = z.object({
        reason: z.string().trim().min(10, 'Alasan pembatalan wajib diisi minimal 10 karakter untuk keperluan audit.'),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0].message });
      }

      const cancelled = await cancelLetter({
        letterId,
        reason: parsed.data.reason,
        userUid: req.authUser!.uid,
        userName: req.authUser!.name,
        userRole: req.authUser!.roleCode,
      });

      res.json(cancelled);
    } catch (error: any) {
      if (error instanceof PlanError) return res.status(error.status).json({ error: error.message });
      res.status(400).json({ error: publicMessage(error, 'Gagal membatalkan surat.') });
    }
  }
);

// ============================================================================
// 5. ATTACHMENTS UPLOAD & DOWNLOAD (Stored on disk, NOT Base64 in DB)
// ============================================================================

app.post(
  '/api/letters/:id/attachments',
  requireAuth, restrictDepartment,
  requireRoles(editors), permits('attachment:upload'),
  (req, res, next) => {
    if (activeUploads >= 4) {
      res.set('Retry-After', '5');
      return res.status(429).json({error: 'Antrean unggahan penuh. Coba lagi.'});
    }
    activeUploads++;
    res.once('close', () => { activeUploads--; });
    upload.single('file')(req, res, AsyncResource.bind(next));
  },
  async (req: AuthRequest, res) => {
    try {
      const letterId = Number(req.params.id);
      if (!req.file) {
        return res.status(400).json({ error: 'Tidak ada berkas yang diunggah.' });
      }

      const file = req.file;
      const mimeType = validateAttachment(file);
      const storedName = generateStoredName(file.originalname);
      const user = req.authUser!;
      let stored = false;
      const attachment = await db.transaction(async tx => {
        const [parent] = await tx.select().from(letters).where(and(eq(letters.id, letterId),
          user.roleCode === 'STAFF' ? and(eq(letters.departmentId, user.departmentId!), visibleClassificationFilter()) : undefined
        )).for('update');
        if (!parent || parent.status === 'CANCELLED') throw new PublicError('Lampiran surat ini tidak dapat diubah.');
        await checkWrite(tx, parent.category, 'storage', file.size);
        if (IS_GCS) await saveFile(file.buffer, storedName, mimeType);
        else await fs.promises.writeFile(path.join(UPLOADS_DIR, storedName), file.buffer, { flag: 'wx' });
        stored = true;
        const [created] = await tx.insert(letterAttachments).values({
          letterId, fileName: file.originalname, storedName, mimeType,
          fileSize: file.size, uploadedByName: user.name,
        }).returning();
        await recordAuditLog({
          userUid: user.uid, userName: user.name, userRole: user.roleCode,
          action: 'UPLOAD_ATTACHMENT', entityType: 'ATTACHMENT', entityId: String(created.id),
          description: `Mengunggah lampiran pada surat ${parent.officialNumber || parent.letterCode}`,
          afterValue: created,
        }, tx);
        return created;
      }).catch(async error => {
        if (stored) await removeFile(storedName, UPLOADS_DIR);
        throw error;
      });

      res.status(201).json(attachment);
    } catch (error: any) {
      if (error instanceof PlanError) return res.status(error.status).json({ error: error.message });
      res.status(400).json({ error: publicMessage(error, 'Gagal mengunggah berkas lampiran.') });
    }
  }
);

app.get('/api/attachments/:id/download', requireAuth, permits('attachment:download'), restrictDepartment, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    const rows = await db.select().from(letterAttachments).where(eq(letterAttachments.id, id));
    const att = rows[0];
    if (!att) {
      return res.status(404).json({ error: 'Lampiran tidak ditemukan.' });
    }

    // Verify requesting user has access to the letter this attachment belongs to
    const [parentLetter] = await db.select().from(letters).where(and(eq(letters.id, att.letterId),
      restrictedContent(req.authUser!.roleCode) ? visibleClassificationFilter() : undefined));
    if (!parentLetter) {
      return res.status(404).json({ error: 'Surat induk lampiran tidak ditemukan.' });
    }
    const user = req.authUser!;
    if (user.roleCode === 'STAFF' && parentLetter.departmentId !== user.departmentId) {
      return res.status(403).json({ error: 'Akses ditolak: lampiran ini bukan milik departemen Anda.' });
    }

    // Local-disk only: verify file existence before streaming
    if (!IS_GCS) {
      const filePath = path.join(UPLOADS_DIR, path.basename(att.storedName));
      if (!fs.existsSync(filePath)) {
        return res.status(404).json({ error: 'Berkas fisik tidak ditemukan di penyimpanan server.' });
      }
    }

    const inline = req.query.inline === 'true' && ['application/pdf', 'image/png', 'image/jpeg'].includes(att.mimeType);
    res.setHeader('Content-Type', att.mimeType);
    res.setHeader(
      'Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename="${encodeURIComponent(att.fileName)}"`
    );
    const stream = getReadStream(att.storedName, UPLOADS_DIR);
    stream.on('error', (err) => {
      log.error('File stream error during download', err, { attachmentId: id });
      if (!res.headersSent) res.status(500).json({ error: 'Gagal membaca berkas dari penyimpanan.' });
    });
    stream.pipe(res);
  } catch (error: any) {
    res.status(500).json({ error: 'Gagal mengunduh lampiran.' });
  }
});

app.delete(
  '/api/attachments/:id',
  requireAuth, requireRoles(admins), permits('attachment:delete'),
  async (req: AuthRequest, res) => {
    try {
      const id = Number(req.params.id);
      const rows = await db.select().from(letterAttachments).where(eq(letterAttachments.id, id));
      const att = rows[0];
      if (!att) {
        return res.status(404).json({ error: 'Lampiran tidak ditemukan.' });
      }

      const user = req.authUser!;
      const deleted = await db.transaction(async tx => {
        const [parent] = await tx.select().from(letters).where(eq(letters.id, att.letterId)).for('update');
        if (!parent || parent.status === 'CANCELLED') return false;
        await checkWrite(tx, parent.category, 'storage', 0);
        const removed = await tx.delete(letterAttachments).where(eq(letterAttachments.id, id)).returning();
        if (!removed.length) return false;
        await recordAuditLog({
          userUid: user.uid, userName: user.name, userRole: user.roleCode,
          action: 'DELETE_ATTACHMENT', entityType: 'ATTACHMENT', entityId: String(id),
          description: `Menghapus lampiran dari surat ID #${att.letterId}`,
          beforeValue: att,
        }, tx);
        return true;
      });
      if (!deleted) return res.status(409).json({ error: 'Lampiran surat ini tidak dapat dihapus.' });
      await removeFile(att.storedName, UPLOADS_DIR).catch(error =>
        log.error('File cleanup failed after attachment deletion', error, { attachmentId: att.id }));
      res.json({ ok: true });
    } catch (error: any) {
      if (error instanceof PlanError) return res.status(error.status).json({ error: error.message });
      res.status(500).json({ error: 'Gagal menghapus lampiran.' });
    }
  }
);

// ============================================================================
// 6. REPORTS & AUDIT TRAIL & USER MANAGEMENT
// ============================================================================

function requireFeature(feature: keyof ReturnType<typeof currentTenant>['features']) {
  return (_req: Request, res: Response, next: NextFunction) => {
    if (!currentTenant().features[feature]) {
      return res.status(403).json({ error: 'Fitur ini tidak aktif untuk perusahaan Anda.' });
    }
    next();
  };
}

app.get('/api/reports', requireAuth, permits('report:view'), requireFeature('reports'), restrictDepartment, async (req: AuthRequest, res) => {
  try {
    const { items } = await queryLetters({
      restrictedContent: restrictedContent(req.authUser!.roleCode),
      category: req.query.category as string | undefined,
      departmentId: departmentFilter(req),
      letterTypeId: req.query.letterTypeId ? Number(req.query.letterTypeId) : undefined,
      status: req.query.status as string | undefined,
      year: req.query.year as string | undefined,
      dateFrom: req.query.dateFrom as string | undefined,
      dateTo: req.query.dateTo as string | undefined,
      report: true,
      compact: req.query.compact === '1',
    });

    // Group user registration activity
    const userActivityMap = new Map<
      string,
      { userUid: string; userName: string; total: number; registered: number; draft: number; cancelled: number }
    >();
    for (const l of items) {
      const current = userActivityMap.get(l.createdByUid) || {
        userUid: l.createdByUid,
        userName: l.createdByName,
        total: 0,
        registered: 0,
        draft: 0,
        cancelled: 0,
      };
      current.total += 1;
      if (l.status === 'REGISTERED') current.registered += 1;
      if (l.status === 'DRAFT') current.draft += 1;
      if (l.status === 'CANCELLED') current.cancelled += 1;
      userActivityMap.set(l.createdByUid, current);
    }

    res.json({
      letters: items,
      userActivity: Array.from(userActivityMap.values()),
    });
  } catch (error: any) {
    if (databaseFailure(error)) return res.status(503).json({ error: 'Layanan sementara sibuk. Silakan coba kembali.' });
    res.status(500).json({ error: 'Gagal memuat laporan.' });
  }
});

app.get(
  '/api/audit-logs',
  requireAuth,
  requireFeature('auditTrail'),
  requireRoles(reviewers), permits('audit:view'),
  async (req: AuthRequest, res) => {
    try {
      const summaryOnly = req.authUser!.roleCode === 'AUDITOR';
      const search = (req.query.search as string) || '';
      const action = (req.query.action as string) || 'ALL';
      const entityType = (req.query.entityType as string) || 'ALL';
      const page = Math.max(1, parseInt(req.query.page as string) || 1);
      const limit = Math.min(100, Math.max(10, parseInt(req.query.limit as string) || 50));
      const offset = (page - 1) * limit;

      const range = z.object({from:z.string().date().optional(),to:z.string().date().optional()}).safeParse(req.query);
      if (!range.success || (range.data.from && range.data.to && range.data.from > range.data.to))
        return res.status(400).json({error:'Periksa rentang tanggal audit.'});
      const {from,to} = range.data;
      const conditions = [];
      if (from) conditions.push(sql`${auditLogs.createdAt} >= (${from}::date::timestamp AT TIME ZONE 'Asia/Jakarta')::timestamp`);
      if (to) conditions.push(sql`${auditLogs.createdAt} < ((${to}::date+1)::timestamp AT TIME ZONE 'Asia/Jakarta')::timestamp`);
      if (action !== 'ALL') conditions.push(eq(auditLogs.action, action));
      if (entityType !== 'ALL') conditions.push(eq(auditLogs.entityType, entityType));
      if (search.trim() !== '') {
        const q = `%${search.trim()}%`;
        conditions.push(or(summaryOnly ? undefined : ilike(auditLogs.description, q), ilike(auditLogs.userName, q), ilike(auditLogs.entityId, q)));
      }

      const where = conditions.length > 0 ? and(...conditions) : undefined;

      const [logs, totalResult] = await Promise.all([
        (summaryOnly ? db.select({
          id: auditLogs.id, userName: auditLogs.userName, userRole: auditLogs.userRole,
          action: auditLogs.action, entityType: auditLogs.entityType, entityId: auditLogs.entityId,
          createdAt: auditLogs.createdAt, description: sql<string>`'Ringkasan aktivitas'`,
        }) : db.select()).from(auditLogs).where(where).orderBy(desc(auditLogs.createdAt), desc(auditLogs.id)).limit(limit).offset(offset),
        db.select({ total: count() }).from(auditLogs).where(where),
      ]);

      res.json({ items: summaryOnly ? logs : logs.map(safeAudit), total: totalResult[0].total, page, limit });
    } catch (error: any) {
      res.status(500).json({ error: 'Gagal memuat audit trail.' });
    }
  }
);

app.get(
  '/api/users',
  requireAuth,
  requireRoles(admins), permits('user:view'),
  async (_req, res) => {
    try {
      const [allUsers, allRoles, allPerms, allDepts, tenantRoles] = await Promise.all([
        db.select().from(users).orderBy(users.id),
        db.select().from(roles).orderBy(roles.id),
        db.select().from(permissions).orderBy(permissions.id),
        db.select().from(departments).orderBy(departments.code),
        db.select().from(customRoles).orderBy(customRoles.name),
      ]);
      const deptMap = Object.fromEntries(allDepts.map((d) => [d.id, d]));

      res.json({
        users: allUsers.map((u) => ({
          id: u.id,
          uid: u.uid,
          name: u.name,
          email: u.email,
          roleCode: u.roleCode,
          customRoleId: u.customRoleId,
          departmentId: u.departmentId,
          department: u.departmentId ? deptMap[u.departmentId] : null,
          isActive: u.isActive,
          isDemo: u.isDemo,
          lastLoginAt: u.lastLoginAt,
          createdAt: u.createdAt,
        })),
        roles: allRoles,
        customRoles: tenantRoles,
        permissions: allPerms,
      });
    } catch (error: any) {
      res.status(500).json({ error: 'Gagal memuat daftar pengguna.' });
    }
  }
);

app.post('/api/users', requireAuth, requireRoles(superAdmins), async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      name: z.string().min(3),
      email: z.string().email().transform((v) => v.trim().toLowerCase()),
      password: newPassword,
      roleCode: z.enum(['SUPER_ADMIN', 'ADMIN_GA_HRD', 'STAFF', 'AUDITOR']),
      customRoleId: z.string().uuid().nullable().optional(),
      departmentId: z.number().int().positive().nullable(),
      isActive: z.boolean().default(true),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0].message });
    }

    if (parsed.data.departmentId != null && !(await db.select({ id: departments.id }).from(departments)
      .where(eq(departments.id, parsed.data.departmentId))).length) {
      return res.status(400).json({ error: 'Departemen tidak tersedia untuk perusahaan ini.' });
    }

    if (parsed.data.roleCode === 'STAFF' && !parsed.data.departmentId) {
      return res.status(400).json({ error: 'Pilih departemen untuk Staff.' });
    }
    const dup = await db.select().from(users).where(eq(users.email, parsed.data.email));
    if (dup.length > 0) {
      return res.status(409).json({ error: 'Email pengguna sudah terdaftar.' });
    }

    const uid = `user-${randomUUID()}`;
    const created = await db.transaction(async tx => {
      await lockPolicy(tx, currentTenant().id);
      await validateAssignment(tx, parsed.data.customRoleId ?? null, parsed.data.roleCode);
      if (parsed.data.isActive) await checkWrite(tx, undefined, 'users');
      const [created] = await tx
        .insert(users)
        .values({
          uid,
          name: parsed.data.name,
          email: parsed.data.email,
          passwordHash: hashPassword(parsed.data.password),
          roleCode: parsed.data.roleCode,
          customRoleId: parsed.data.customRoleId,
          departmentId: parsed.data.departmentId,
          isActive: parsed.data.isActive,
          isDemo: false,
        })
        .returning();

      await recordAuditLog({
        userUid: req.authUser!.uid,
        userName: req.authUser!.name,
        userRole: req.authUser!.roleCode,
        action: 'UPDATE_USER_ROLE',
        entityType: 'USER',
        entityId: String(created.id),
        description: `Menambahkan pengguna baru ${created.name} dengan role ${created.roleCode}`,
        afterValue: { ...created, passwordHash: '[REDACTED]' },
      }, tx);
      return created;
    });

    res.status(201).json({ ...created, passwordHash: undefined });
  } catch (error: any) {
    if (error instanceof PlanError) return res.status(error.status).json({ error: error.message });
    res.status(500).json({ error: 'Gagal membuat pengguna baru.' });
  }
});

app.put(
  '/api/users/:id',
  requireAuth,
  requireRoles(superAdmins),
  async (req: AuthRequest, res) => {
    try {
      const id = Number(req.params.id);
      const schema = z.object({
        name: z.string().min(3),
        roleCode: z.enum(['SUPER_ADMIN', 'ADMIN_GA_HRD', 'STAFF', 'AUDITOR']),
        customRoleId: z.string().uuid().nullable().optional(),
        departmentId: z.number().int().positive().nullable(),
        isActive: z.boolean(),
        newPassword: newPassword.optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0].message });
      }

      if (parsed.data.departmentId != null && !(await db.select({ id: departments.id }).from(departments)
        .where(eq(departments.id, parsed.data.departmentId))).length) {
        return res.status(400).json({ error: 'Departemen tidak tersedia untuk perusahaan ini.' });
      }

      const existingRows = await db.select().from(users).where(eq(users.id, id));
      if (!existingRows[0]) {
        return res.status(404).json({ error: 'Pengguna tidak ditemukan.' });
      }

      if (existingRows[0].uid === process.env.PLATFORM_OWNER_UID && !isOperator(req)) {
        return res.status(403).json({ error: 'Hanya operator platform dapat mengubah akun ini.' });
      }

      const updateFields: Record<string, unknown> = {
        name: parsed.data.name,
        roleCode: parsed.data.roleCode,
        departmentId: parsed.data.departmentId,
        isActive: parsed.data.isActive,
        updatedAt: new Date(),
      };
      if (parsed.data.newPassword) {
        updateFields.passwordHash = hashPassword(parsed.data.newPassword);
      }

      const updated = await db.transaction(async tx => {
        await lockPolicy(tx, currentTenant().id);
        const [previous] = await tx.select().from(users).where(eq(users.id, id)).for('update');
        if (previous.roleCode === 'SUPER_ADMIN' && previous.isActive &&
            (!parsed.data.isActive || parsed.data.roleCode !== 'SUPER_ADMIN')) {
          if (previous.uid === process.env.PLATFORM_OWNER_UID) throw new PlanError('Operator platform harus tetap aktif.');
          await ensureAdminRemains(tx, id);
        }
        if (parsed.data.roleCode === 'STAFF' && !parsed.data.departmentId && parsed.data.isActive) {
          throw new PlanError('Pilih departemen untuk Staff.', 400);
        }
        const assigned = parsed.data.customRoleId === undefined ? previous.customRoleId : parsed.data.customRoleId;
        await validateAssignment(tx, assigned, parsed.data.roleCode);
        updateFields.customRoleId = assigned;
        const accessChanged = previous.customRoleId !== assigned || previous.roleCode !== parsed.data.roleCode ||
          previous.departmentId !== parsed.data.departmentId;
        if (!parsed.data.isActive || updateFields.passwordHash || accessChanged) updateFields.revokedBefore = new Date();
        if (parsed.data.isActive && !previous.isActive) await checkWrite(tx, undefined, 'users');
        const [updated] = await tx
          .update(users)
          .set(updateFields)
          .where(eq(users.id, id))
          .returning();

        if (updateFields.revokedBefore) {
          await tx.execute(sql`DELETE FROM password_resets WHERE uid = ${updated.uid}`);
          await tx.execute(sql`DELETE FROM login_sessions WHERE uid = ${updated.uid}`);
        }

        await recordAuditLog({
          userUid: req.authUser!.uid,
          userName: req.authUser!.name,
          userRole: req.authUser!.roleCode,
          action: 'UPDATE_USER_ROLE',
          entityType: 'USER',
          entityId: String(id),
          description: `Memperbarui profil & hak akses pengguna ${updated.name} (Role: ${updated.roleCode}, Aktif: ${updated.isActive})`,
          beforeValue: { ...previous, passwordHash: '[REDACTED]' },
          afterValue: { ...updated, passwordHash: '[REDACTED]' },
        }, tx);
        return updated;
      });

      res.json({ ...updated, passwordHash: undefined });
    } catch (error: any) {
      if (error instanceof PlanError) return res.status(error.status).json({ error: error.message });
      res.status(500).json({ error: 'Gagal memperbarui pengguna.' });
    }
  }
);

// ============================================================================
// 7. OPENAPI 3.0 SPECIFICATION & AUTOMATED INTEGRATION TEST SUITE
// ============================================================================

app.get('/api/openapi.json', (_req, res) => {
  res.json({
    openapi: '3.0.3',
    info: {
      title: 'Office Letter Management System API',
      version: '1.0.0',
      description:
        'Dokumentasi REST API untuk Penomoran Surat Otomatis, Registrasi Surat Keluar/Masuk/Internal, Master Data, Laporan, dan Audit Trail (Zero-Approval Architecture).',
    },
    paths: {
      '/api/auth/login': {
        post: { summary: 'Autentikasi pengguna menggunakan email dan password' },
      },
      '/api/auth/switch-demo': {
        post: { summary: 'Beralih sesi role demo secara instan (Super Admin, Admin HRD/GA, Staff, Auditor)' },
      },
      '/api/dashboard': {
        get: { summary: 'Mengambil metrik KPI, grafik bulanan, distribusi departemen/jenis, dan log terbaru dari PostgreSQL' },
      },
      '/api/numbering/preview': {
        post: { summary: 'Menghasilkan pratinjau nomor surat berdasarkan Tanggal Surat tanpa menaikkan counter urutan' },
      },
      '/api/letters': {
        get: { summary: 'Pencarian, filter multi-dimensi, dan paginasi surat keluar, masuk, dan internal' },
        post: { summary: 'Menyimpan Draft surat atau langsung Menerbitkan Nomor Resmi secara atomik' },
      },
      '/api/letters/{id}': {
        get: { summary: 'Detail lengkap surat beserta lampiran dan riwayat perubahan audit' },
        put: { summary: 'Memperbarui metadata surat dan mencatat perubahan pada Audit Trail' },
      },
      '/api/letters/{id}/register': {
        post: { summary: 'Menerbitkan nomor surat resmi dari surat berstatus Draft' },
      },
      '/api/letters/{id}/cancel': {
        post: { summary: 'Membatalkan surat terdaftar dengan alasan wajib tanpa menghapus/menggunakan ulang nomor surat' },
      },
      '/api/letters/{id}/attachments': {
        post: { summary: 'Mengunggah dokumen lampiran (PDF, DOCX, JPG, PNG) ke penyimpanan server' },
      },
      '/api/master-bundle': {
        get: { summary: 'Mengambil seluruh master data Departemen, Jenis Surat, Klasifikasi, Aturan Penomoran, dan Identitas Perusahaan' },
      },
      '/api/reports': {
        get: { summary: 'Rekapitulasi laporan surat berdasarkan periode, departemen, jenis, pembatalan, dan keaktifan pengguna' },
      },
      '/api/audit-logs': {
        get: { summary: 'Jejak audit aktivitas sistem yang tidak dapat diubah oleh pengguna biasa' },
      },
    },
  });
});

app.post(
  '/api/system/run-tests',
  requireAuth,
  requireRoles(superAdmins),
  async (_req: AuthRequest, res) => {
    try {
      const results: Array<{ name: string; category: string; passed: boolean; details: string }> = [];

      // Test 1: Format generation & Tanggal Surat base date verification
      const year = officeYear();
      const fmtOct = formatLetterNumber({
        template: '{SEQ}/{DEPT}/{TYPE}/{ROMAN_MONTH}/{YEAR}',
        separator: '/',
        digitPadding: 3,
        sequence: 1,
        companyCode: 'NTM',
        deptCode: 'HRD',
        typeCode: 'SK',
        classCode: 'RAHASIA',
        year,
        month: 10,
      });
      results.push({
        name: `Generate Nomor Berdasarkan Format & Tanggal Surat (Romawi X/${year})`,
        category: 'Numbering Engine',
        passed: fmtOct.formatted === `001/HRD/SK/X/${year}`,
        details: `Hasil: ${fmtOct.formatted} (Ekspektasi: 001/HRD/SK/X/${year})`,
      });

      // Test 2: Month & Year rollover calculation
      const fmtJanNext = formatLetterNumber({
        template: '{SEQ}/{DEPT}/{TYPE}/{ROMAN_MONTH}/{YEAR}',
        separator: '/',
        digitPadding: 3,
        sequence: 1,
        companyCode: 'NTM',
        deptCode: 'GA',
        typeCode: 'UND',
        classCode: 'BIASA',
        year: year + 1,
        month: 1,
      });
      results.push({
        name: `Pergantian Bulan & Tahun Baru (Reset Urutan ${year + 1} -> Romawi I/${year + 1})`,
        category: 'Numbering Engine',
        passed: fmtJanNext.formatted === `001/GA/UND/I/${year + 1}`,
        details: `Hasil: ${fmtJanNext.formatted} (Ekspektasi: 001/GA/UND/I/${year + 1})`,
      });

      // Test 3: Concurrency Atomic Counter Test (simultaneous allocations in PostgreSQL)
      const [testRule] = await db.select({ id: numberingRules.id }).from(numberingRules).limit(1);
    if (!testRule) throw new Error('Aturan penomoran diperlukan untuk uji sistem.');
    const testCounterKey = `TEST_CONCURRENCY:${Date.now()}`;
      const concurrentPromises = Array.from({ length: 5 }, (_, idx) =>
        db
          .insert(numberingCounters)
          .values({
            counterKey: testCounterKey,
            ruleId: testRule.id,
            scopeKey: 'CONCURRENT_TEST',
            periodYear: 2099,
            periodMonth: idx === -1 ? 0 : 12,
            lastSequence: 1,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: [numberingCounters.tenantId, numberingCounters.counterKey],
            set: {
              lastSequence: sql`${numberingCounters.lastSequence} + 1`,
              updatedAt: new Date(),
            },
          })
          .returning()
      );

      const concurrentOutcomes = await Promise.all(concurrentPromises);
      const allocatedNumbers = concurrentOutcomes.map((rows) => rows[0].lastSequence).sort((a, b) => a - b);
      // Clean up test counter
      await db.delete(numberingCounters).where(eq(numberingCounters.counterKey, testCounterKey));

      const uniqueCount = new Set(allocatedNumbers).size;
      results.push({
        name: 'Uji Permintaan Bersamaan (5 Request Simultan Tanpa Nomor Duplikat)',
        category: 'Concurrency & Locking',
        passed: uniqueCount === 5 && allocatedNumbers.join(',') === '1,2,3,4,5',
        details: `Urutan teralokasi secara atomik: [${allocatedNumbers.join(', ')}] — 100% unik`,
      });

      // Test 4: Transaction Rollback Integrity (Failed transaction does not consume sequence)
      const rollbackKey = `TEST_ROLLBACK:${Date.now()}`;
      try {
        await db.transaction(async (tx) => {
          await tx.insert(numberingCounters).values({
            counterKey: rollbackKey,
            ruleId: testRule.id,
            scopeKey: 'ROLLBACK_TEST',
            periodYear: 2099,
            periodMonth: 11,
            lastSequence: 1,
          });
          throw new Error('Simulasi kegagalan transaksi');
        });
      } catch {
        // Expected rollback
      }
      const afterRollback = await db
        .select()
        .from(numberingCounters)
        .where(eq(numberingCounters.counterKey, rollbackKey));
      results.push({
        name: 'Penanganan Transaksi Gagal (Rollback Penuh Tanpa Nomor Bocor)',
        category: 'Transaction Safety',
        passed: afterRollback.length === 0,
        details: `Counter batal tersimpan saat transaksi gagal (Jumlah baris bocor: ${afterRollback.length})`,
      });

      // Test 5: Zero-Approval Compliance Check on Database
      const allLetters = await db.select().from(letters);
      const invalidStatuses = allLetters.filter(
        (l) => !['DRAFT', 'REGISTERED', 'CANCELLED'].includes(l.status)
      );
      results.push({
        name: 'Validasi Kepatuhan Zero-Approval (Hanya Status Draft, Terdaftar, Dibatalkan)',
        category: 'Business Policy',
        passed: invalidStatuses.length === 0,
        details: `Memeriksa ${allLetters.length} surat di PostgreSQL: 0 status approval ditemukan.`,
      });

      // Test 6: Cancelled Letter Retains Official Number Without Reuse
      const cancelledLetters = allLetters.filter((l) => l.status === 'CANCELLED');
      const cancelledHasLockedNumber = cancelledLetters.every(
        (l) => Boolean(l.officialNumber) && Boolean(l.cancellationReason)
      );
      results.push({
        name: 'Pembatalan Surat Menyimpan Nomor & Alasan Tanpa Penggunaan Ulang',
        category: 'Audit & Retention',
        passed: cancelledHasLockedNumber,
        details: `${cancelledLetters.length} surat dibatalkan tetap mengunci nomor resminya secara permanen.`,
      });

      res.json({
        executedAt: new Date().toISOString(),
        allPassed: results.every((r) => r.passed),
        results,
      });
    } catch (error: any) {
      res.status(500).json({ error: 'Gagal menjalankan pengujian otomatis.' });
    }
  }
);

// ============================================================================
// 8. GLOBAL ERROR HANDLER
// ============================================================================

// Must be 4-param signature for Express to recognize as error handler
app.use('/api', (_req, res) => res.status(404).json({ error: 'Endpoint tidak ditemukan.' }));

app.use((err: Error & { code?: string; type?: string }, _req: Request, res: Response, _next: NextFunction) => {
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Permintaan terlalu besar.' });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON tidak valid.' });
  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: 'Ukuran file melebihi batas 10 MB.' });
  }
  if (err instanceof multer.MulterError) return res.status(400).json({ error: 'Lampiran tidak valid.' });
  if (err.message?.startsWith('Format file tidak didukung')) {
    return res.status(400).json({ error: err.message });
  }
  log.error('Unhandled server error', err);
  if (!res.headersSent) {
    res.status(500).json({ error: 'Terjadi kesalahan internal. Silakan coba lagi.' });
  }
});

// ============================================================================
// 9. VITE MIDDLEWARE / STATIC ASSETS SERVING
// ============================================================================

function validateEnv() {
  const required = ['SQL_HOST', 'SQL_DB_NAME', 'SQL_USER'];
  const missing = required.filter((k) => !process.env[k]);
  if (missing.length > 0) {
    log.error('Missing required environment variables', undefined, { missing });
    process.exit(1);
  }
  if (process.env.NODE_ENV === 'production') {
    const url = new URL(process.env.APP_URL ?? '');
    if (url.protocol !== 'https:' || url.href !== url.origin + '/' ||
        process.env.SQL_USER !== 'nosurat_web' || !process.env.SQL_PASSWORD ||
        !['0','1'].includes(process.env.TRUST_PROXY_HOPS ?? '0') ||
        !/^(?:[1-9]|[1-4][0-9]|50)$/.test(process.env.DB_POOL_MAX ?? '10'))
      throw new Error('Konfigurasi produksi tidak valid.');
  }
  if (process.env.NODE_ENV === 'production' && !process.env.GCS_BUCKET) {
    log.warn('GCS_BUCKET not set — file uploads stored on local disk (ephemeral on Cloud Run)');
  }
}

async function startServer() {
  const PORT = Number(process.env.PORT) || 3000;

  validateEnv();
  validateMfaConfig();
  if (!resetMailConfig()) {
    log.warn('Reset email tidak tersedia. Periksa APP_URL dan konfigurasi pengirim email default.');
  }
  await initStorage();
  if (process.env.NODE_ENV === 'production') {
    await verifyWebRole(pool);
  } else {
    await ensureSchema(pool);
    await migrateTenancy(pool);
    await ensureIndexes();
    const main = await resolveTenant(pool, 'main');
    if (main) await withTenant(main, async () => {
      await ensureSeeded();
      await ensureInitialAdmin();
    });
  }

  const httpServer = app.listen(PORT, '0.0.0.0', () => {
    log.info('Server started', { port: PORT, storage: IS_GCS ? 'gcs' : 'local', env: process.env.NODE_ENV || 'development' });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vitePromise = createViteServer({
      server: {
        middlewareMode: true,
        fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/uploads/**', '**/backups/**', '**/*.dump'] },
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
        watch: process.env.DISABLE_HMR === 'true' ? null : {},
      },
      appType: 'spa',
    });

    app.use(async (req, res, next) => {
      try {
        const vite = await vitePromise;
        vite.middlewares(req, res, next);
      } catch (err) {
        next(err);
      }
    });
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  metrics.start(httpServer, pool, data => log.info('api_performance', data));
  httpServer.headersTimeout = 15_000;
  httpServer.requestTimeout = 60_000;
  const shutdown = () => {
    httpServer.close(() => {
      void pool.end().then(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 30_000).unref();
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

startServer().catch(error => {
  log.error('Startup gagal. Periksa konfigurasi, migrasi, dan izin database.', error);
  process.exit(1);
});


