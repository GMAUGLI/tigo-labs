import { z } from 'zod';
import type { Queryable } from '../db/pool';
import { conflict, notFound } from '../lib/errors';
import { hashPassword, MIN_PASSWORD_LENGTH } from './auth/password';
import { destroyUserSessions } from './auth/sessions';
import type { UserDto, UserRole } from '../../shared/types';

export const createUserSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email().max(200)),
  name: z.string().trim().min(1).max(100),
  role: z.enum(['admin', 'operator']),
  password: z.string().min(MIN_PASSWORD_LENGTH).max(200),
});

export const updateUserSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    role: z.enum(['admin', 'operator']).optional(),
    isActive: z.boolean().optional(),
    password: z.string().min(MIN_PASSWORD_LENGTH).max(200).optional(),
  })
  .strict();

export interface UserRow extends UserDto {
  isActive: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

const SELECT = `SELECT id, email, name, role, is_active AS "isActive", created_at AS "createdAt", last_login_at AS "lastLoginAt" FROM app_user`;

export async function listUsers(db: Queryable): Promise<UserRow[]> {
  const { rows } = await db.query<UserRow>(`${SELECT} ORDER BY created_at`);
  return rows;
}

export async function createUser(db: Queryable, input: z.infer<typeof createUserSchema>): Promise<UserRow> {
  const hash = await hashPassword(input.password);
  try {
    const { rows } = await db.query<{ id: string }>(
      'INSERT INTO app_user (email, name, role, password_hash) VALUES ($1, $2, $3, $4) RETURNING id',
      [input.email, input.name, input.role, hash],
    );
    return (await getUser(db, rows[0]!.id))!;
  } catch (err) {
    if ((err as { code?: string }).code === '23505') throw conflict('EMAIL_TAKEN', 'A user with this e-mail already exists');
    throw err;
  }
}

export async function getUser(db: Queryable, id: string): Promise<UserRow | null> {
  const { rows } = await db.query<UserRow>(`${SELECT} WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

export async function updateUser(
  db: Queryable,
  id: string,
  patch: z.infer<typeof updateUserSchema>,
  actorId: string,
): Promise<UserRow> {
  const user = await getUser(db, id);
  if (!user) throw notFound('User');
  if (id === actorId && (patch.isActive === false || (patch.role && patch.role !== 'admin'))) {
    throw conflict('SELF_LOCKOUT', 'You cannot deactivate or demote your own account');
  }
  if ((patch.isActive === false || patch.role === 'operator') && user.role === 'admin') {
    const { rows } = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM app_user WHERE role = 'admin' AND is_active AND id <> $1`,
      [id],
    );
    if ((rows[0]?.n ?? 0) === 0) throw conflict('LAST_ADMIN', 'At least one active administrator is required');
  }
  const sets: string[] = [];
  const values: unknown[] = [];
  const set = (col: string, v: unknown) => {
    values.push(v);
    sets.push(`${col} = $${values.length}`);
  };
  if (patch.name !== undefined) set('name', patch.name);
  if (patch.role !== undefined) set('role', patch.role satisfies UserRole);
  if (patch.isActive !== undefined) set('is_active', patch.isActive);
  if (patch.password !== undefined) set('password_hash', await hashPassword(patch.password));
  if (sets.length > 0) {
    values.push(id);
    await db.query(`UPDATE app_user SET ${sets.join(', ')} WHERE id = $${values.length}`, values);
  }
  if (patch.isActive === false || patch.password !== undefined) await destroyUserSessions(db, id);
  return (await getUser(db, id))!;
}

/** Creates the first administrator from env on an empty database (idempotent). */
export async function bootstrapAdmin(
  db: Queryable,
  opts: { email?: string; password?: string; name: string },
  log: (msg: string) => void,
): Promise<void> {
  const { rows } = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM app_user');
  if ((rows[0]?.n ?? 0) > 0) return;
  if (!opts.email || !opts.password) {
    log('No users exist. Set BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD, or run "npm run user:create".');
    return;
  }
  await createUser(db, { email: opts.email.toLowerCase(), password: opts.password, name: opts.name, role: 'admin' });
  log(`Created bootstrap administrator ${opts.email}`);
}
