import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config';
import { checkSession } from '../services/session.service';

export interface AuthPayload {
  userId: string;
  username: string;
  role: string;
  /** Set while the user still has to replace a temporary password. */
  mcp?: boolean;
  /** Session version — must match users.token_version (see session.service). */
  tv?: number;
}

/** Routes a user may call while a password change is still pending. */
const PASSWORD_CHANGE_ALLOWED = ['/api/auth/me', '/api/auth/change-password', '/api/auth/logout'];

export interface AuthRequest extends Request {
  user?: AuthPayload;
}

export async function authMiddleware(req: AuthRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Access token required' });
  }

  const token = authHeader.split(' ')[1];

  let decoded: AuthPayload;
  try {
    decoded = jwt.verify(token, config.jwt.secret) as AuthPayload;
  } catch (err: any) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Token expired', code: 'TOKEN_EXPIRED' });
    }
    return res.status(401).json({ error: 'Invalid token' });
  }

  // Instant revocation: disabled accounts and revoked sessions stop here.
  try {
    const problem = await checkSession(decoded.userId, decoded.tv);
    if (problem) {
      return res.status(401).json({ error: 'Session is no longer valid', code: problem });
    }
  } catch (err: any) {
    console.error('[Auth] session check failed:', err.message);
    return res.status(503).json({ error: 'Service temporarily unavailable' });
  }

  // Enforce "must change temporary password" on the SERVER, not just the UI.
  if (decoded.mcp) {
    const url = (req.originalUrl || '').split('?')[0];
    if (!PASSWORD_CHANGE_ALLOWED.includes(url)) {
      return res.status(403).json({ error: 'Password change required', code: 'PASSWORD_CHANGE_REQUIRED' });
    }
  }
  req.user = decoded;
  next();
}

export function adminMiddleware(req: AuthRequest, res: Response, next: NextFunction) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  next();
}

export function generateAccessToken(payload: AuthPayload): string {
  return jwt.sign(payload, config.jwt.secret, {
    expiresIn: config.jwt.expiresIn as any,
  });
}

export function generateRefreshToken(payload: AuthPayload): string {
  return jwt.sign(payload, config.jwt.refreshSecret, {
    expiresIn: config.jwt.refreshExpiresIn as any,
  });
}

export function verifyRefreshToken(token: string): AuthPayload {
  return jwt.verify(token, config.jwt.refreshSecret) as AuthPayload;
}
