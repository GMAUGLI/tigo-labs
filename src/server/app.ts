import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { z } from 'zod';
import type { Config } from './config';
import type { Db } from './db/pool';
import type { IkeaClient } from './ikea/client';
import { indexProductData } from './ikea/mapper';
import { AppError, badRequest, forbidden, notFound, toAppError, unauthorized } from './lib/errors';
import { toCsv } from './lib/csv';
import { getDummyHash, hashPassword, MIN_PASSWORD_LENGTH, verifyPassword } from './modules/auth/password';
import { createSession, destroySession, findSession, SESSION_COOKIE, type SessionUser } from './modules/auth/sessions';
import { getSettings, saveSettings, settingsSchema } from './modules/settings';
import { createUser, createUserSchema, listUsers, updateUser, updateUserSchema } from './modules/users';
import { getOrderDetail, getOrderRow, isUuid, listOrders, queueCounts } from './modules/orders/repo';
import {
  createOrderSchema,
  intakeSchema,
  itemsSchema,
  OrdersService,
  statusChangeSchema,
  updateOrderSchema,
} from './modules/orders/service';
import { normalizeItemNo } from '../shared/ikea-ref';
import { QUEUE_IDS, type QueueId } from '../shared/status';
import { IL_STORES, isKnownStore, storeName } from '../shared/stores';
import { formatILS } from '../shared/money';

declare module 'fastify' {
  interface FastifyRequest {
    user: SessionUser | null;
  }
}

export interface AppDeps {
  config: Config;
  db: Db;
  ikea: IkeaClient;
  version?: string;
}

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function parse<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) {
    const issues = result.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
    throw badRequest(issues[0] ? `${issues[0].field ? `${issues[0].field}: ` : ''}${issues[0].message}` : 'Invalid request', {
      issues,
    });
  }
  return result.data;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config, db, ikea } = deps;
  const app = Fastify({
    trustProxy: config.TRUST_PROXY,
    bodyLimit: 256 * 1024,
    logger:
      config.LOG_LEVEL === 'silent'
        ? false
        : {
            level: config.LOG_LEVEL,
            // Never log credentials or session material.
            redact: ['req.headers.cookie', 'req.headers.authorization', 'req.headers["x-csrf-token"]', 'res.headers["set-cookie"]'],
            // Query strings may hold search terms with client names or phones: log the path only.
            serializers: {
              req: (req: { method: string; url: string; id: string }) => ({ method: req.method, url: req.url.split('?')[0], id: req.id }),
            },
          },
    genReqId: () => crypto.randomUUID(),
  });

  const orders = new OrdersService(db, ikea, { retailUnit: config.IKEA_RETAIL_UNIT, language: config.IKEA_LANGUAGE });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'https://www.ikea.com'],
        styleSrc: ["'self'", "'unsafe-inline'"],
        scriptSrc: ["'self'"],
        connectSrc: ["'self'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        upgradeInsecureRequests: config.cookieSecure ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
    hsts: config.cookieSecure ? { maxAge: 31_536_000 } : false,
  });
  await app.register(cookie);
  await app.register(rateLimit, { global: false });

  app.decorateRequest('user', null);

  // Resolve the session for API calls.
  app.addHook('onRequest', async (req) => {
    if (!req.url.startsWith('/api/')) return;
    const token = req.cookies[SESSION_COOKIE];
    req.user = token ? await findSession(db, token) : null;
  });

  // Defence in depth against cross-site requests: SameSite cookies + Origin check + CSRF token.
  app.addHook('preHandler', async (req) => {
    if (!req.url.startsWith('/api/') || !MUTATING.has(req.method)) return;
    const origin = req.headers.origin;
    if (origin) {
      const allowed = config.PUBLIC_ORIGIN ? new URL(config.PUBLIC_ORIGIN).host : req.headers.host;
      let originHost: string | null = null;
      try {
        originHost = new URL(origin).host;
      } catch {
        /* invalid origin */
      }
      if (originHost !== allowed) throw forbidden('Cross-origin request rejected');
    }
    if (req.url.startsWith('/api/public/') || req.url === '/api/auth/login') return;
    if (!req.user) throw unauthorized();
    if (req.headers['x-csrf-token'] !== req.user.csrfToken) throw forbidden('Security token is missing or expired. Reload the page.');
  });

  const requireUser = async (req: FastifyRequest) => {
    if (!req.user) throw unauthorized();
  };
  const requireAdmin = async (req: FastifyRequest) => {
    if (!req.user) throw unauthorized();
    if (req.user.role !== 'admin') throw forbidden('Only administrators can do this');
  };
  const actor = (req: FastifyRequest) => ({ id: req.user!.id });

  app.setErrorHandler((err, req, reply) => {
    const appErr = toAppError(err);
    if (appErr) {
      if (appErr.statusCode >= 500) req.log.warn({ code: appErr.code, msg: appErr.message }, 'upstream failure');
      return reply.status(appErr.statusCode).send({ error: { code: appErr.code, message: appErr.message, details: appErr.details } });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) {
      const code = status === 429 ? 'RATE_LIMITED' : 'BAD_REQUEST';
      const message = status === 429 ? 'Too many attempts. Please wait a few minutes.' : (err as Error).message;
      return reply.status(status).send({ error: { code, message } });
    }
    req.log.error({ err }, 'unhandled error');
    return reply.status(500).send({ error: { code: 'INTERNAL', message: 'Something went wrong on the server.' } });
  });

  // ---------- health ----------
  app.get('/api/health', async () => ({ status: 'ok', service: 'TIGO Labs', version: deps.version ?? 'dev' }));
  app.get('/api/ready', async (_req, reply) => {
    try {
      await db.query('SELECT 1');
      return { status: 'ok', database: 'ok' };
    } catch {
      return reply.status(503).send({ status: 'error', database: 'unavailable' });
    }
  });

  // ---------- auth ----------
  const loginSchema = z.object({ email: z.string().trim().toLowerCase().max(200), password: z.string().min(1).max(200) });
  app.post(
    '/api/auth/login',
    { config: { rateLimit: { max: config.LOGIN_RATE_LIMIT_PER_15MIN, timeWindow: '15 minutes' } } },
    async (req, reply) => {
      const body = parse(loginSchema, req.body);
      const { rows } = await db.query<{ id: string; password_hash: string; is_active: boolean }>(
        'SELECT id, password_hash, is_active FROM app_user WHERE email = $1',
        [body.email],
      );
      const user = rows[0];
      const ok = await verifyPassword(body.password, user?.password_hash ?? (await getDummyHash()));
      if (!user || !ok || !user.is_active) throw new AppError(401, 'INVALID_CREDENTIALS', 'Wrong e-mail or password');
      const session = await createSession(db, user.id, config.SESSION_TTL_DAYS, req.headers['user-agent']);
      await db.query('UPDATE app_user SET last_login_at = now() WHERE id = $1', [user.id]);
      reply.setCookie(SESSION_COOKIE, session.token, {
        httpOnly: true,
        secure: config.cookieSecure,
        sameSite: 'lax',
        path: '/',
        expires: session.expiresAt,
      });
      const me = await findSession(db, session.token);
      return { user: publicUser(me!), csrfToken: session.csrfToken };
    },
  );
  app.post('/api/auth/logout', async (req, reply) => {
    if (req.user) await destroySession(db, req.user.tokenHash);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });
  app.get('/api/auth/me', async (req) =>
    req.user ? { user: publicUser(req.user), csrfToken: req.user.csrfToken } : { user: null, csrfToken: null },
  );

  // Any signed-in user changes their own password; other sessions of that user are signed out.
  const passwordSchema = z
    .object({ currentPassword: z.string().min(1).max(200), newPassword: z.string().min(MIN_PASSWORD_LENGTH).max(200) })
    .strict();
  app.post(
    '/api/auth/password',
    { preHandler: requireUser, config: { rateLimit: { max: config.LOGIN_RATE_LIMIT_PER_15MIN, timeWindow: '15 minutes' } } },
    async (req) => {
      const body = parse(passwordSchema, req.body);
      const { rows } = await db.query<{ password_hash: string }>('SELECT password_hash FROM app_user WHERE id = $1', [req.user!.id]);
      if (!rows[0] || !(await verifyPassword(body.currentPassword, rows[0].password_hash))) {
        throw new AppError(422, 'WRONG_PASSWORD', 'The current password is not correct', { field: 'currentPassword' });
      }
      if (body.newPassword === body.currentPassword) throw new AppError(422, 'SAME_PASSWORD', 'Choose a different password', { field: 'newPassword' });
      await db.query('UPDATE app_user SET password_hash = $2 WHERE id = $1', [req.user!.id, await hashPassword(body.newPassword)]);
      await db.query('DELETE FROM user_session WHERE user_id = $1 AND token_hash <> $2', [req.user!.id, req.user!.tokenHash]);
      return { ok: true };
    },
  );

  // ---------- users (admin) ----------
  app.get('/api/users', { preHandler: requireAdmin }, async () => ({ users: await listUsers(db) }));
  app.post('/api/users', { preHandler: requireAdmin }, async (req, reply) => {
    const user = await createUser(db, parse(createUserSchema, req.body));
    return reply.status(201).send({ user });
  });
  app.patch<{ Params: { id: string } }>('/api/users/:id', { preHandler: requireAdmin }, async (req) => {
    if (!isUuid(req.params.id)) throw notFound('User');
    return { user: await updateUser(db, req.params.id, parse(updateUserSchema, req.body), req.user!.id) };
  });

  // ---------- settings ----------
  app.get('/api/settings', { preHandler: requireUser }, async () => ({ settings: await getSettings(db), stores: IL_STORES }));
  app.put('/api/settings', { preHandler: requireAdmin }, async (req) => ({
    settings: await saveSettings(db, parse(settingsSchema, req.body), req.user!.id),
  }));

  // ---------- catalog lookup (operator preview of article numbers) ----------
  app.get<{ Querystring: { items?: string; storeId?: string } }>('/api/catalog', { preHandler: requireUser }, async (req) => {
    const storeId = req.query.storeId ?? (await getSettings(db)).defaultStoreId;
    if (!isKnownStore(storeId)) throw badRequest('Unknown store');
    const numbers = (req.query.items ?? '')
      .split(',')
      .map((s) => normalizeItemNo(s))
      .filter((s): s is string => !!s)
      .slice(0, 50);
    if (numbers.length === 0) throw badRequest('Give one or more article numbers');
    const meta = indexProductData(await ikea.getItemsMeta(storeId, numbers), storeId);
    return {
      items: numbers.map((n) => {
        const m = meta.get(n);
        return m
          ? { itemNo: n, found: true, type: m.itemType, name: m.name, description: m.description, imageUrl: m.imageUrl, price: m.regularPrice, stock: m.stock }
          : { itemNo: n, found: false };
      }),
    };
  });

  // ---------- orders ----------
  const listQuery = z.object({
    queue: z.enum(QUEUE_IDS as [QueueId, ...QueueId[]]).default('active'),
    q: z.string().max(100).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
  });
  app.get('/api/orders', { preHandler: requireUser }, async (req) => {
    const q = parse(listQuery, req.query);
    const [list, counts] = await Promise.all([listOrders(db, q), queueCounts(db)]);
    return { ...list, counts };
  });
  app.get('/api/orders/export.csv', { preHandler: requireUser }, async (req, reply) => {
    const q = parse(listQuery, { ...(req.query as object), limit: 200 });
    const rows: (string | number | null)[][] = [];
    for (let offset = 0; offset < 10_000; offset += 200) {
      const page = await listOrders(db, { ...q, limit: 200, offset });
      for (const o of page.orders) {
        rows.push([o.number, o.status, o.createdAt, o.clientName, o.phone, o.email, o.address, storeName(o.storeId), o.deliveryDate, o.itemLines, o.packages, formatILS(o.extraFee), formatILS(o.total), o.importStatus, o.stockIssueCount]);
      }
      if (page.orders.length < 200) break;
    }
    const csv = toCsv(
      ['Order', 'Status', 'Created', 'Client', 'Phone', 'Email', 'Address', 'Store', 'Delivery date', 'Items', 'Packages', 'Extra fee', 'Total', 'Import', 'Stock issues'],
      rows,
    );
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="tigo-orders-${q.queue}.csv"`)
      .header('cache-control', 'no-store')
      .send(csv);
  });
  app.post('/api/orders', { preHandler: requireUser }, async (req, reply) => {
    const result = await orders.create(parse(createOrderSchema, req.body), actor(req));
    return reply.status(201).send(result);
  });
  app.get<{ Params: { id: string } }>('/api/orders/:id', { preHandler: requireUser }, async (req) => {
    const order = await getOrderDetail(db, req.params.id);
    if (!order) throw notFound('Order');
    return { order };
  });
  app.patch<{ Params: { id: string } }>('/api/orders/:id', { preHandler: requireUser }, async (req) => {
    await orders.update(req.params.id, parse(updateOrderSchema, req.body), actor(req));
    return { order: await getOrderDetail(db, req.params.id) };
  });
  app.post<{ Params: { id: string } }>('/api/orders/:id/status', { preHandler: requireUser }, async (req) => {
    await ensureOrder(req.params.id);
    await orders.changeStatus(req.params.id, parse(statusChangeSchema, req.body), actor(req));
    return { order: await getOrderDetail(db, req.params.id) };
  });
  app.post<{ Params: { id: string } }>('/api/orders/:id/import', { preHandler: requireUser }, async (req) => {
    const body = parse(z.object({ from: z.enum(['customer', 'working']).default('customer') }), req.body ?? {});
    await ensureOrder(req.params.id);
    const outcome = await orders.reimport(req.params.id, body.from, actor(req));
    return { importStatus: outcome.importStatus, order: await getOrderDetail(db, req.params.id) };
  });
  app.put<{ Params: { id: string } }>('/api/orders/:id/items', { preHandler: requireUser }, async (req) => {
    await ensureOrder(req.params.id);
    const body = parse(itemsSchema, req.body);
    const outcome = await orders.setItems(req.params.id, body.items, actor(req));
    return { importStatus: outcome.importStatus, order: await getOrderDetail(db, req.params.id) };
  });
  app.post<{ Params: { id: string } }>('/api/orders/:id/availability', { preHandler: requireUser }, async (req) => {
    await ensureOrder(req.params.id);
    const result = await orders.recheckAvailability(req.params.id, actor(req));
    return { ...result, order: await getOrderDetail(db, req.params.id) };
  });
  app.patch<{ Params: { id: string; lineId: string } }>(
    '/api/orders/:id/pick-lines/:lineId',
    { preHandler: requireUser },
    async (req) => {
      await ensureOrder(req.params.id);
      const body = parse(z.object({ picked: z.boolean() }).strict(), req.body);
      const lineId = Number(req.params.lineId);
      if (!Number.isInteger(lineId) || lineId <= 0) throw notFound('Pick line');
      await orders.setPicked(req.params.id, lineId, body.picked, actor(req));
      return { ok: true };
    },
  );

  async function ensureOrder(id: string) {
    if (!(await getOrderRow(db, id))) throw notFound('Order');
  }

  // ---------- public intake ----------
  app.get('/api/public/config', async () => {
    const s = await getSettings(db);
    return { intakeEnabled: s.intakeEnabled, businessName: s.businessName, storeName: storeName(s.defaultStoreId) };
  });
  app.post(
    '/api/public/orders',
    { config: { rateLimit: { max: config.INTAKE_RATE_LIMIT_PER_HOUR, timeWindow: '1 hour' } } },
    async (req, reply) => {
      const result = await orders.intake(parse(intakeSchema, req.body));
      return reply.status(result.duplicate ? 200 : 201).send({ reference: result.reference });
    },
  );

  // ---------- static web app (SPA) ----------
  const staticDir = resolveStaticDir(config.STATIC_DIR);
  if (staticDir) {
    await app.register(fastifyStatic, {
      root: staticDir,
      wildcard: true,
      index: ['index.html'],
      list: false,
      cacheControl: false,
      setHeaders: (res, path) => {
        res.header('cache-control', /[\\/]assets[\\/]/.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
  }
  app.setNotFoundHandler((req, reply) => {
    const isPage = req.method === 'GET' && !req.url.startsWith('/api/') && !/\.[a-z0-9]{2,5}(\?|$)/i.test(req.url);
    if (staticDir && isPage) return reply.header('cache-control', 'no-cache').sendFile('index.html');
    return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Not found' } });
  });

  return app;
}

function publicUser(u: SessionUser) {
  return { id: u.id, email: u.email, name: u.name, role: u.role };
}

function resolveStaticDir(configured?: string): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = configured ? [resolve(configured)] : [join(here, '..', 'web'), join(here, '..', '..', 'dist', 'web')];
  // A built app has index.html *and* hashed assets; this skips src/web when running from source.
  return candidates.find((c) => existsSync(join(c, 'index.html')) && existsSync(join(c, 'assets'))) ?? null;
}
