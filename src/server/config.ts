import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0', 'yes', 'no'])
  .transform((v) => v === 'true' || v === '1' || v === 'yes');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DATABASE_SSL: bool.optional(),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
  MIGRATE_ON_START: bool.default(true),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  TRUST_PROXY: bool.default(true),
  COOKIE_SECURE: bool.optional(),
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(14),
  PUBLIC_ORIGIN: z.string().url().optional(),
  IKEA_API_BASE: z.string().url().default('https://api.commerce.ikea.com'),
  IKEA_RETAIL_UNIT: z.string().regex(/^[a-z]{2}$/).default('il'),
  IKEA_LANGUAGE: z.string().regex(/^[a-z]{2}$/).default('he'),
  IKEA_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(15000),
  IKEA_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
  INTAKE_RATE_LIMIT_PER_HOUR: z.coerce.number().int().min(1).max(1000).default(10),
  LOGIN_RATE_LIMIT_PER_15MIN: z.coerce.number().int().min(1).max(1000).default(10),
  BOOTSTRAP_ADMIN_EMAIL: z.string().email().optional(),
  BOOTSTRAP_ADMIN_PASSWORD: z.string().min(12).optional(),
  BOOTSTRAP_ADMIN_NAME: z.string().default('Administrator'),
  STATIC_DIR: z.string().optional(),
});

export type Config = z.infer<typeof schema> & { cookieSecure: boolean };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid configuration:\n${lines}`);
  }
  const c = parsed.data;
  return { ...c, cookieSecure: c.COOKIE_SECURE ?? c.NODE_ENV === 'production' };
}
