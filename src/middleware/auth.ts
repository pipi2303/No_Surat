import { databaseFailure } from '../db/writeQueue.ts';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { customRoles } from '../db/schema.ts';
import { knownRole, effectiveActions, type Action } from '../lib/roleAccess.ts';
import { currentTenant } from '../db/tenancy.ts';
import { mandatory } from '../lib/mfa.ts';
import { activeSession } from '../lib/sessions.ts';
import { Request, Response, NextFunction } from 'express';

export interface AuthenticatedUser {
  customRoleId?: string | null;
  customRoleName?: string;
  grants?: Action[];
  id: number;
  uid: string;
  name: string;
  email: string;
  roleCode: 'SUPER_ADMIN' | 'ADMIN_GA_HRD' | 'STAFF' | 'AUDITOR';
  departmentId: number | null;
  isActive: boolean;
  isDemo: boolean;
}

export interface AuthRequest extends Request {
  authUser?: AuthenticatedUser;
  provider?: string;
}

export function requestToken(req: Request) {
  if (req.headers.authorization) return req.headers.authorization.match(/^Bearer (.+)$/)?.[1]?.trim();
  const handle = req.get('X-Surat-Session');
  if (!handle || !/^cookie_[a-f0-9]{16}$/.test(handle)) return;
  const token = req.headers.cookie?.match(/(?:^|; *)surat_session=(session_[a-f0-9]{64})(?:;|$)/)?.[1];
  if (token?.slice(8, 24) === handle.slice(7)) return token;
}

export function permits(action: Action) {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.authUser?.grants?.includes(action))
      return res.status(403).json({ error: 'Tindakan ini di luar izin peran Anda.' });
    next();
  };
}

async function applyRole(user: AuthenticatedUser, id: string | null) {
  const { features } = currentTenant();
  if (!id) {
    user.grants = effectiveActions(user.roleCode, features);
    return;
  }
  const [role] = await db.select().from(customRoles).where(eq(customRoles.id, id));
  if (!role || user.roleCode !== role.base) throw new Error('Peran tidak tersedia.');
  user.customRoleId = id;
  user.customRoleName = role.name;
  user.grants = effectiveActions(user.roleCode, features, role.grants);
}

export const requireAuth = async (req: AuthRequest, res: Response, next: NextFunction) => {
  const token = requestToken(req);
  if (!token) {
    return res.status(401).json({ error: 'Tidak terautentikasi: Token akses tidak ditemukan.' });
  }

  try {
    const IS_PRODUCTION = process.env.NODE_ENV === 'production';

    if (!token.startsWith('session_')) return res.status(401).json({ error: 'Silakan masuk kembali.' });
    const session = await activeSession(token);
    if (!session || (session.provider === 'google' && !currentTenant().features.google))
      return res.status(401).json({ error: 'Sesi berakhir. Silakan masuk kembali.' });
    const dbUser = session;
    if (
      !knownRole(dbUser.roleCode) ||
      !dbUser.isActive ||
      (IS_PRODUCTION && dbUser.isDemo) ||
      (mandatory(dbUser) && !session.verified)
    ) {
      return res.status(401).json({ error: 'Sesi tidak tersedia. Silakan masuk kembali.' });
    }
    req.provider = session.provider;
    req.authUser = {
      id: dbUser.id,
      uid: dbUser.uid,
      name: dbUser.name,
      email: dbUser.email,
      roleCode: dbUser.roleCode as AuthenticatedUser['roleCode'],
      departmentId: dbUser.departmentId,
      isActive: dbUser.isActive,
      isDemo: dbUser.isDemo,
    };
    await applyRole(req.authUser, dbUser.customRoleId);
    return next();
  } catch (error) {
    if (databaseFailure(error)) {
      return res.status(503).json({ error: 'Layanan sementara sibuk. Periksa status terakhir sebelum mencoba kembali.' });
    }
    console.error('Error verifying token:', error instanceof Error ? error.name : 'unknown');
    return res.status(401).json({ error: 'Sesi tidak valid atau telah berakhir. Silakan login kembali.' });
  }
};

export const requireRoles = (
  allowedRoles: ReadonlyArray<'SUPER_ADMIN' | 'ADMIN_GA_HRD' | 'STAFF' | 'AUDITOR'>,
) => {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.authUser) {
      return res.status(401).json({ error: 'Tidak terautentikasi.' });
    }
    if (!allowedRoles.includes(req.authUser.roleCode)) {
      return res.status(403).json({
        error: `Akses ditolak: Peran Anda (${req.authUser.roleCode}) tidak memiliki kewenangan untuk tindakan ini.`,
      });
    }
    return next();
  };
};
