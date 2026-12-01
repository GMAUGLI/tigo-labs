import { createHash, randomBytes } from 'node:crypto';
import type { Queryable } from '../../db/pool';
import type { UserDto, UserRole } from '../../../shared/types';

export const SESSION_COOKIE = 'tigo_session';

export interface SessionUser extends UserDto {
  csrfToken: string;
  tokenHash: string;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export async function createSession(
  db: Queryable,
  userId: string,
  ttlDays: number,
  userAgent: string | undefined,
): Promise<{ token: string; csrfToken: string; expiresAt: Date }> {
  const token = randomBytes(32).toString('base64url');
  const csrfToken = randomBytes(24).toString('base64url');
  const expiresAt = new Date(Date.now() + ttlDays * 86_400_000);
  await db.query(
    `INSERT INTO user_session (token_hash, user_id, csrf_token, expires_at, user_agent) VALUES ($1, $2, $3, $4, $5)`,
    [sha256(token), userId, csrfToken, expiresAt, userAgent?.slice(0, 300) ?? null],
  );
  // Opportunistic cleanup keeps the table small without a scheduler.
  await db.query(`DELETE FROM user_session WHERE expires_at < now() - interval '1 day'`);
  return { token, csrfToken, expiresAt };
}

export async function findSession(db: Queryable, token: string): Promise<SessionUser | null> {
  if (!token || token.length > 100) return null;
  const tokenHash = sha256(token);
  const { rows } = await db.query<{
    id: string;
    email: string;
    name: string;
    role: UserRole;
    csrf_token: string;
    last_seen_at: Date;
  }>(
    `SELECT u.id, u.email, u.name, u.role, s.csrf_token, s.last_seen_at
       FROM user_session s JOIN app_user u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now() AND u.is_active`,
    [tokenHash],
  );
  const row = rows[0];
  if (!row) return null;
  if (Date.now() - row.last_seen_at.getTime() > 5 * 60_000) {
    await db.query('UPDATE user_session SET last_seen_at = now() WHERE token_hash = $1', [tokenHash]);
  }
  return { id: row.id, email: row.email, name: row.name, role: row.role, csrfToken: row.csrf_token, tokenHash };
}

export async function destroySession(db: Queryable, tokenHash: string): Promise<void> {
  await db.query('DELETE FROM user_session WHERE token_hash = $1', [tokenHash]);
}

export async function destroyUserSessions(db: Queryable, userId: string): Promise<void> {
  await db.query('DELETE FROM user_session WHERE user_id = $1', [userId]);
}
