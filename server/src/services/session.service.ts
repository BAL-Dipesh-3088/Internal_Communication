/**
 * Session revocation.
 *
 * Every token carries `tv` (the user's token_version). A request is accepted
 * only while the user is active AND the token's version matches the DB.
 * revokeUserSessions() bumps the version → all existing tokens for that user
 * stop working at once, and their live sockets are disconnected.
 *
 * Lookups are cached briefly (single app process) and the cache is updated
 * immediately on revoke, so revocation is instant without a DB hit per request.
 */
import { query } from '../database/connection';

interface SessionState { tv: number; active: boolean; at: number }
const CACHE_MS = 15_000;
const cache = new Map<string, SessionState>();

export async function getSessionState(userId: string): Promise<{ tv: number; active: boolean } | null> {
  const hit = cache.get(userId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit;
  const r = await query('SELECT token_version, is_active FROM users WHERE id = $1', [userId]);
  if (r.rows.length === 0) { cache.delete(userId); return null; }
  const state = { tv: Number(r.rows[0].token_version) || 0, active: r.rows[0].is_active === true, at: Date.now() };
  cache.set(userId, state);
  return state;
}

/** Returns null when the session is valid, else a reason code. */
export async function checkSession(userId: string, tokenVersion: number | undefined): Promise<null | 'USER_NOT_FOUND' | 'ACCOUNT_DISABLED' | 'SESSION_REVOKED'> {
  const s = await getSessionState(userId);
  if (!s) return 'USER_NOT_FOUND';
  if (!s.active) return 'ACCOUNT_DISABLED';
  if ((tokenVersion ?? 0) !== s.tv) return 'SESSION_REVOKED';
  return null;
}

/** Invalidate every existing session of a user and drop their live sockets. */
export async function revokeUserSessions(userId: string, reason: string, opts: { disconnectDelayMs?: number } = {}): Promise<number> {
  const r = await query(
    'UPDATE users SET token_version = token_version + 1 WHERE id = $1 RETURNING token_version, is_active',
    [userId],
  );
  if (r.rows.length === 0) return 0;
  const tv = Number(r.rows[0].token_version);
  cache.set(userId, { tv, active: r.rows[0].is_active === true, at: Date.now() });
  const drop = async () => {
    try {
      const { getIO } = await import('./socket.service');
      getIO().in(`user:${userId}`).disconnectSockets(true);
    } catch { /* socket server not ready — tokens are revoked anyway */ }
  };
  // A delay lets the CURRENT device store its fresh tokens first (password
  // change), so its socket reconnects with the new token instead of logging out.
  if (opts.disconnectDelayMs) setTimeout(drop, opts.disconnectDelayMs); else await drop();
  console.log(`[Session] Revoked sessions for ${userId} (${reason})`);
  return tv;
}

/** Forget cached state (e.g. after an is_active change made elsewhere). */
export function invalidateSessionCache(userId: string) {
  cache.delete(userId);
}
