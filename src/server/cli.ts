/**
 * Maintenance commands.
 *   tsx src/server/cli.ts migrate
 *   tsx src/server/cli.ts user:create --email a@b.c --name "Name" [--role admin|operator]
 *     (password is read from TIGO_NEW_PASSWORD or prompted on stdin, never from argv)
 */
import { createInterface } from 'node:readline/promises';
import { loadConfig } from './config';
import { migrate } from './db/migrate';
import { createPool } from './db/pool';
import { createUser, createUserSchema } from './modules/users';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function readPassword(): Promise<string> {
  if (process.env.TIGO_NEW_PASSWORD) return process.env.TIGO_NEW_PASSWORD;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const pw = await rl.question('Password (min 12 chars): ');
  rl.close();
  return pw.trim();
}

async function run() {
  const command = process.argv[2];
  const config = loadConfig();
  const db = createPool({ connectionString: config.DATABASE_URL, ssl: config.DATABASE_SSL, max: 2 });
  try {
    if (command === 'migrate') {
      const applied = await migrate(db, (m) => console.log(m));
      console.log(applied.length ? `Applied ${applied.length} migration(s)` : 'Database is up to date');
    } else if (command === 'user:create') {
      await migrate(db);
      const input = createUserSchema.parse({
        email: arg('email'),
        name: arg('name') ?? 'Operator',
        role: arg('role') ?? 'operator',
        password: await readPassword(),
      });
      const user = await createUser(db, input);
      console.log(`Created ${user.role} ${user.email}`);
    } else {
      console.log('Commands: migrate | user:create --email <e> --name <n> [--role admin|operator]');
      process.exitCode = 1;
    }
  } finally {
    await db.end();
  }
}

run().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
