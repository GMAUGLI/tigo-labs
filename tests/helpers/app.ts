import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { buildApp } from '../../src/server/app';
import { loadConfig } from '../../src/server/config';
import { migrate } from '../../src/server/db/migrate';
import { createPool, type Db } from '../../src/server/db/pool';
import { IkeaClient } from '../../src/server/ikea/client';
import { createUser } from '../../src/server/modules/users';
import { IkeaReplay } from './ikea-replay';

export const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://tigo:tigo_dev_only@127.0.0.1:5432/tigo_labs_test';
export const ADMIN = { email: 'admin@tigo.test', password: 'admin-password-123', name: 'Test Admin' };
export const OPERATOR = { email: 'operator@tigo.test', password: 'operator-password-1', name: 'Test Operator' };

export interface TestContext {
  app: FastifyInstance;
  db: Db;
  ikea: IkeaReplay;
  close: () => Promise<void>;
}

/** Fresh schema + app wired to a real Postgres and a local IKEA replay server. */
export async function setup(env: Record<string, string> = {}): Promise<TestContext> {
  const ikea = new IkeaReplay();
  await ikea.start();
  const db = createPool({ connectionString: TEST_DB, max: 5 });
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(db);
  await createUser(db, { ...ADMIN, role: 'admin' });
  await createUser(db, { ...OPERATOR, role: 'operator' });
  const config = loadConfig({
    DATABASE_URL: TEST_DB,
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    IKEA_API_BASE: ikea.url,
    IKEA_MAX_RETRIES: '1',
    IKEA_TIMEOUT_MS: '3000',
    ...env,
  });
  const client = new IkeaClient({ apiBase: ikea.url, retailUnit: 'il', language: 'he', timeoutMs: 3000, maxRetries: 1 });
  const app = await buildApp({ config, db, ikea: client, version: 'test' });
  await app.ready();
  return {
    app,
    db,
    ikea,
    close: async () => {
      await app.close();
      await db.end();
      await ikea.stop();
    },
  };
}

/** A signed-in browser-like session: cookie jar + CSRF header. */
export class Session {
  cookie = '';
  csrf = '';
  constructor(private readonly app: FastifyInstance) {}

  static async login(app: FastifyInstance, user = ADMIN): Promise<Session> {
    const s = new Session(app);
    const res = await s.request('POST', '/api/auth/login', { email: user.email, password: user.password });
    if (res.statusCode !== 200) throw new Error(`login failed: ${res.body}`);
    return s;
  }

  async request(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<LightMyRequestResponse> {
    const res = await this.app.inject({
      method: method as 'GET',
      url,
      payload: body === undefined ? undefined : (body as object),
      headers: { ...(this.cookie ? { cookie: this.cookie } : {}), ...(this.csrf ? { 'x-csrf-token': this.csrf } : {}), ...headers },
    });
    const setCookie = res.headers['set-cookie'];
    const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
    if (first) this.cookie = first.split(';')[0]!;
    if (url === '/api/auth/login' && res.statusCode === 200) this.csrf = res.json().csrfToken;
    return res;
  }

  get = (url: string) => this.request('GET', url);
  post = (url: string, body?: unknown) => this.request('POST', url, body ?? {});
  patch = (url: string, body: unknown) => this.request('PATCH', url, body);
  put = (url: string, body: unknown) => this.request('PUT', url, body);
}

export const SYNTHETIC_CLIENT = { clientName: 'Synthetic Client', phone: '050-000-0000', address: '1 Synthetic St, Testville' };
