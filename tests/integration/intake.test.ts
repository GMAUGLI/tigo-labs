import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Session, setup, type TestContext } from '../helpers/app';

let t: TestContext;
let admin: Session;

beforeAll(async () => {
  t = await setup({ INTAKE_RATE_LIMIT_PER_HOUR: '12', LOGIN_RATE_LIMIT_PER_15MIN: '4' });
  admin = await Session.login(t.app);
});
afterAll(async () => t.close());
beforeEach(() => t.ikea.reset());

const submit = (body: Record<string, unknown>, ip = '10.0.0.1') =>
  t.app.inject({
    method: 'POST',
    url: '/api/public/orders',
    payload: { clientName: 'Synthetic Customer', phone: '052-000-0000', address: '5 Synthetic Rd', listUrl: 'https://www.ikea.com/il/he/favourites/lists/share/PUB001/', ...body },
    remoteAddress: ip,
  });

describe('public order form', () => {
  it('accepts a valid order and imports the list', async () => {
    t.ikea.lists.set('PUB001', [{ itemNo: '20207410', itemQty: '2' }]);
    const res = await submit({ idempotencyKey: randomUUID() });
    expect(res.statusCode, res.body).toBe(201);
    const { reference } = res.json();
    expect(Object.keys(res.json())).toEqual(['reference']); // nothing else leaks to the public
    const list = (await admin.get(`/api/orders?queue=new&q=%23${reference}`)).json();
    expect(list.orders[0]).toMatchObject({ source: 'intake', importStatus: 'ok', itemLines: 1 });
  });

  it('stores the requested shopping date separately from the confirmed one', async () => {
    t.ikea.lists.set('PUB001', [{ itemNo: '20207410', itemQty: '1' }]);
    const future = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
    const res = await submit({ requestedDate: future }, '10.0.0.3');
    expect(res.statusCode, res.body).toBe(201);
    const o = (await admin.get(`/api/orders?queue=new&q=%23${res.json().reference}`)).json().orders[0];
    expect(o).toMatchObject({ requestedDate: future, deliveryDate: null });
    expect((await submit({ requestedDate: '2020-01-01' }, '10.0.0.3')).statusCode).toBe(400);
  });

  it('prices stair carrying from the client’s answers, and waits for the operator when unknown', async () => {
    t.ikea.lists.set('PUB001', [{ itemNo: '20207410', itemQty: '1' }]);
    const stairs = await submit({ apartmentFloor: '3', elevator: 'no' }, '10.0.0.4');
    expect(stairs.statusCode, stairs.body).toBe(201);
    let o = (await admin.get(`/api/orders?queue=new&q=%23${stairs.json().reference}`)).json().orders[0];
    let d = (await admin.get(`/api/orders/${o.id}`)).json().order;
    expect(d.totals).toMatchObject({ stairFee: 12_000, total: 24_500 + 30_000 + 12_000, final: true });
    expect(d.stairFeeStandard).toBe(12_000);

    const unknown = await submit({ apartmentFloor: '10+', elevator: 'no' }, '10.0.0.4');
    o = (await admin.get(`/api/orders?queue=new&q=%23${unknown.json().reference}`)).json().orders[0];
    expect(o.totalFinal).toBe(false);
    d = (await admin.get(`/api/orders/${o.id}`)).json().order;
    expect(d.totals.stairFee).toBeNull();
    const res = await admin.patch(`/api/orders/${o.id}`, { version: d.version, stairFeeOverride: 30_000 });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().order.totals).toMatchObject({ stairFee: 30_000, final: true });
    expect((await admin.get(`/api/orders?queue=new&q=%23${unknown.json().reference}`)).json().orders[0].totalFinal).toBe(true);
    expect((await submit({ apartmentFloor: '11' }, '10.0.0.4')).statusCode).toBe(400);
  });

  it('is idempotent for double submits', async () => {
    t.ikea.lists.set('PUB001', [{ itemNo: '20207410', itemQty: '1' }]);
    const key = randomUUID();
    const [a, b] = await Promise.all([submit({ idempotencyKey: key }), submit({ idempotencyKey: key })]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 201]);
    expect(a.json().reference).toBe(b.json().reference);
  });

  it('tells the customer when the list does not exist and creates no order', async () => {
    const before = (await admin.get('/api/orders?queue=all')).json().total;
    const res = await submit({ listUrl: 'https://www.ikea.com/il/he/favourites/lists/share/NOPE99/' });
    expect(res.statusCode).toBe(422);
    expect(res.json().error).toMatchObject({ code: 'IKEA_LIST_NOT_FOUND', details: { field: 'listUrl' } });
    expect((await admin.get('/api/orders?queue=all')).json().total).toBe(before);
  });

  it('keeps the order when IKEA is down', async () => {
    t.ikea.failMode = { status: 503, times: 100 };
    const res = await submit({ listUrl: 'PUB002' });
    expect(res.statusCode).toBe(201);
    const list = (await admin.get(`/api/orders?queue=new&q=%23${res.json().reference}`)).json();
    expect(list.orders[0].importStatus).toBe('failed');
  });

  it('validates input', async () => {
    expect((await submit({ listUrl: 'https://example.com/x' })).json().error.code).toBe('LIST_NOT_IKEA');
    expect((await submit({ phone: null, email: null })).statusCode).toBe(400);
    expect((await submit({ email: 'not-an-email', phone: null })).statusCode).toBe(400);
    expect((await submit({ clientName: '' })).statusCode).toBe(400);
    expect((await submit({ extra: 'field' })).statusCode).toBe(400);
    expect((await submit({ website: 'http://spam.example' })).statusCode).toBe(400); // honeypot
  });

  it('can be closed by an administrator', async () => {
    const s = (await admin.get('/api/settings')).json().settings;
    await admin.put('/api/settings', { ...s, intakeEnabled: false });
    const res = await submit({}, '10.0.0.9');
    expect(res.statusCode).toBe(403);
    expect((await t.app.inject('/api/public/config')).json().intakeEnabled).toBe(false);
    await admin.put('/api/settings', { ...s, intakeEnabled: true });
  });

  it('rate-limits per client address', async () => {
    t.ikea.lists.set('PUB001', [{ itemNo: '20207410', itemQty: '1' }]);
    const codes: number[] = [];
    for (let i = 0; i < 14; i += 1) codes.push((await submit({}, '10.0.0.77')).statusCode);
    expect(codes.slice(0, 12).every((c) => c === 201)).toBe(true);
    expect(codes.slice(12)).toEqual([429, 429]);
    expect((await submit({}, '10.0.0.78')).statusCode).toBe(201);
  });
});

describe('login brute-force protection', () => {
  it('rate-limits login attempts', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      const res = await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'x@tigo.test', password: 'wrong-password' }, remoteAddress: '10.9.9.9' });
      codes.push(res.statusCode);
    }
    expect(codes.slice(0, 4)).toEqual([401, 401, 401, 401]);
    expect(codes.slice(4)).toEqual([429, 429]);
  });
});
