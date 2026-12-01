import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withTx, type Db } from './pool';

/** Locates migrations both from source (tsx) and from the bundled dist/server. */
function migrationsDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [join(here, 'migrations'), join(here, 'db', 'migrations'), join(here, '..', '..', 'src', 'server', 'db', 'migrations')];
  for (const c of candidates) {
    try {
      if (readdirSync(c).some((f) => f.endsWith('.sql'))) return c;
    } catch {
      /* try next */
    }
  }
  throw new Error('Migrations directory not found');
}

/**
 * Applies pending *.sql migrations in filename order, each in its own
 * transaction. An advisory lock prevents two instances migrating at once.
 */
export async function migrate(db: Db, log: (msg: string) => void = () => undefined): Promise<string[]> {
  const dir = migrationsDir();
  const files = readdirSync(dir)
    .filter((f) => /^\d+_.+\.sql$/.test(f))
    .sort();
  const applied: string[] = [];
  const lockClient = await db.connect();
  try {
    await lockClient.query('SELECT pg_advisory_lock(727001)');
    await lockClient.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
    );
    const { rows } = await lockClient.query<{ version: string }>('SELECT version FROM schema_migrations');
    const done = new Set(rows.map((r) => r.version));
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = readFileSync(join(dir, file), 'utf8');
      await withTx(db, async (tx) => {
        await tx.query(sql);
        await tx.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
      });
      log(`applied migration ${file}`);
      applied.push(file);
    }
  } finally {
    await lockClient.query('SELECT pg_advisory_unlock(727001)').catch(() => undefined);
    lockClient.release();
  }
  return applied;
}
