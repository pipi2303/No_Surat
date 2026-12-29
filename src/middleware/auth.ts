import { sessionUser } from '../lib/sessions.ts';
import { Request, Response, NextFunction } from 'express';
import { adminAuth } from '../lib/firebase-admin.ts';
import { getOrCreateUser, getUserByUid } from '../db/repository.ts';

export interface AuthenticatedUser {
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
}

export function requestToken(req: Request) {
  if (req.headers.authorization) return req.headers.authorization.match(/^Bearer (.+)$/)?.[1]?.trim();
  const handle = req.get('X-Surat-Session');
  if (!handle || !/^cookie_[a-f0-9]{16}$/.test(handle)) return;
  const token = req.headers.cookie?.match(/(?:^|; *)surat_session=(session_[a-f0-9]{64})(?:;|$)/)?.[1];
  if (token?.slice(8, 24) === handle.slice(7)) return token;
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  const token = requestToken(req);
  if (!token) {
    return res.status(401).json({ error: 'Tidak terautentikasi: Token akses tidak ditemukan.' });
  }


  const demoRoleHeader = req.headers['x-demo-uid'] as string | undefined;

  try {
    const IS_PRODUCTION = process.env.NODE_ENV === 'production';

    if (token.startsWith('session_')) {
      const uid = await sessionUser(token);
      const dbUser = uid && await getUserByUid(uid);
      if (!dbUser || !dbUser.isActive || (IS_PRODUCTION && dbUser.isDemo)) {
        return res.status(401).json({ error: 'Akun pengguna tidak ditemukan atau nonaktif.' });
      }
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
      return next();
    }

    // 2. Standard Firebase ID Token verification
    const decodedToken = await adminAuth.verifyIdToken(token);

    // Demo role switcher — dev/staging only, and only to demo accounts
    if (demoRoleHeader && !IS_PRODUCTION) {
      const switchedUser = await getUserByUid(demoRoleHeader);
      if (switchedUser && switchedUser.isActive && switchedUser.isDemo) {
        req.authUser = {
          id: switchedUser.id,
          uid: switchedUser.uid,
          name: switchedUser.name,
          email: switchedUser.email,
          roleCode: switchedUser.roleCode as AuthenticatedUser['roleCode'],
          departmentId: switchedUser.departmentId,
          isActive: switchedUser.isActive,
          isDemo: switchedUser.isDemo,
        };
        return next();
      }
    }

    if (!decodedToken.email || !decodedToken.email_verified) {
      return res.status(403).json({ error: 'Akun Firebase harus memiliki alamat email yang terdaftar.' });
    }
    const dbUser = await getOrCreateUser(decodedToken.uid, decodedToken.email, decodedToken.name);

    if (!dbUser.isActive) {
      return res.status(403).json({ error: 'Akun Anda berstatus nonaktif. Hubungi Super Admin.' });
    }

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
    return next();
  } catch (error) {
    console.error('Error verifying token:', error);
    return res.status(401).json({ error: 'Sesi tidak valid atau telah berakhir. Silakan login kembali.' });
  }
};

export const requireRoles = (allowedRoles: Array<'SUPER_ADMIN' | 'ADMIN_GA_HRD' | 'STAFF' | 'AUDITOR'>) => {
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
