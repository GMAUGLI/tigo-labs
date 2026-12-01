import { buildApp } from './app';
import { loadConfig } from './config';
import { migrate } from './db/migrate';
import { createPool } from './db/pool';
import { IkeaClient } from './ikea/client';
import { bootstrapAdmin } from './modules/users';

const VERSION = process.env.APP_VERSION ?? '0.1.0';

async function main() {
  const config = loadConfig();
  const db = createPool({ connectionString: config.DATABASE_URL, ssl: config.DATABASE_SSL, max: config.DATABASE_POOL_MAX });
  const log = (msg: string) => console.log(`[tigo-labs] ${msg}`);

  if (config.MIGRATE_ON_START) await migrate(db, log);
  await bootstrapAdmin(
    db,
    { email: config.BOOTSTRAP_ADMIN_EMAIL, password: config.BOOTSTRAP_ADMIN_PASSWORD, name: config.BOOTSTRAP_ADMIN_NAME },
    log,
  );

  const app = await buildApp({
    config,
    db,
    version: VERSION,
    ikea: new IkeaClient({
      apiBase: config.IKEA_API_BASE,
      retailUnit: config.IKEA_RETAIL_UNIT,
      language: config.IKEA_LANGUAGE,
      timeoutMs: config.IKEA_TIMEOUT_MS,
      maxRetries: config.IKEA_MAX_RETRIES,
      logger: { warn: (obj, msg) => console.warn(`[ikea] ${msg}`, obj) },
    }),
  });

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    app.log.info(`${signal} received, shutting down`);
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    await app.close().catch(() => undefined);
    await db.end().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await app.listen({ host: config.HOST, port: config.PORT });
}

main().catch((err) => {
  console.error('[tigo-labs] failed to start:', err instanceof Error ? err.message : err);
  process.exit(1);
});
