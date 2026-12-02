import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ADMIN, OPERATOR, Session, setup, SYNTHETIC_CLIENT, type TestContext } from '../helpers/app';
import type { OrderDetail } from '../../src/shared/types';

let t: TestContext;
let admin: Session;

beforeAll(async () => {
  t = await setup({ LOGIN_RATE_LIMIT_PER_15MIN: '50', INTAKE_RATE_LIMIT_PER_HOUR: '100' });
  admin = await Session.login(t.app);
});
afterAll(async () => t.close());
beforeEach(() => t.ikea.reset());

async function createFromList(code: string, lines: [string, number][], extra: Record<string, unknown> = {}) {
  t.ikea.lists.set(code, lines.map(([itemNo, q]) => ({ itemNo, itemQty: String(q) })));
  const res = await admin.post('/api/orders', {
    ...SYNTHETIC_CLIENT,
    source: { type: 'list', url: `https://www.ikea.com/il/he/favourites/lists/share/${code}/` },
    ...extra,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: string; number: number; importStatus: string };
}
const detail = async (id: string) => (await admin.get(`/api/orders/${id}`)).json().order as OrderDetail;

describe('health', () => {
  it('reports liveness and database readiness', async () => {
    expect((await t.app.inject('/api/health')).json()).toMatchObject({ status: 'ok' });
    expect((await t.app.inject('/api/ready')).json()).toEqual({ status: 'ok', database: 'ok' });
  });
});

describe('authentication & request security', () => {
  it('rejects wrong credentials with the same message for unknown users', async () => {
    const s = new Session(t.app);
    const wrong = await s.post('/api/auth/login', { email: ADMIN.email, password: 'nope-nope-nope' });
    const unknown = await s.post('/api/auth/login', { email: 'ghost@tigo.test', password: 'nope-nope-nope' });
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json().error.message).toBe(unknown.json().error.message);
  });

  it('issues an HttpOnly SameSite session cookie and never exposes it to JS', async () => {
    const res = await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: ADMIN.email, password: ADMIN.password } });
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/tigo_session=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(res.json()).not.toHaveProperty('token');
  });

  it('requires a session for operator APIs', async () => {
    expect((await t.app.inject('/api/orders')).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'POST', url: '/api/orders', payload: {} })).statusCode).toBe(401);
  });

  it('requires the CSRF token on state-changing requests', async () => {
    const s = await Session.login(t.app, OPERATOR);
    const csrf = s.csrf;
    s.csrf = '';
    const res = await s.post('/api/orders', { ...SYNTHETIC_CLIENT, source: { type: 'none' } });
    expect(res.statusCode).toBe(403);
    s.csrf = csrf;
    expect((await s.post('/api/orders', { ...SYNTHETIC_CLIENT, source: { type: 'none' } })).statusCode).toBe(201);
  });

  it('rejects cross-origin state-changing requests', async () => {
    const res = await admin.request('POST', '/api/orders', { ...SYNTHETIC_CLIENT, source: { type: 'none' } }, { origin: 'https://evil.example' });
    expect(res.statusCode).toBe(403);
  });

  it('logout invalidates the session server-side', async () => {
    const s = await Session.login(t.app, OPERATOR);
    const cookie = s.cookie;
    expect((await s.post('/api/auth/logout')).statusCode).toBe(200);
    const reuse = await t.app.inject({ url: '/api/orders', headers: { cookie } });
    expect(reuse.statusCode).toBe(401);
  });

  it('lets a user change their own password and signs out their other sessions', async () => {
    const a = await Session.login(t.app, OPERATOR);
    const b = await Session.login(t.app, OPERATOR);
    expect((await a.post('/api/auth/password', { currentPassword: 'wrong-password-x', newPassword: 'another-password-1' })).statusCode).toBe(422);
    expect((await a.post('/api/auth/password', { currentPassword: OPERATOR.password, newPassword: 'short' })).statusCode).toBe(400);
    expect((await a.post('/api/auth/password', { currentPassword: OPERATOR.password, newPassword: 'another-password-1' })).statusCode).toBe(200);
    expect((await a.get('/api/orders')).statusCode).toBe(200); // this session stays
    expect((await b.get('/api/orders')).statusCode).toBe(401); // the other one is signed out
    expect((await a.post('/api/auth/password', { currentPassword: 'another-password-1', newPassword: OPERATOR.password })).statusCode).toBe(200);
  });

  it('keeps settings and user management for administrators', async () => {
    const op = await Session.login(t.app, OPERATOR);
    expect((await op.get('/api/settings')).statusCode).toBe(200);
    expect((await op.put('/api/settings', {})).statusCode).toBe(403);
    expect((await op.get('/api/users')).statusCode).toBe(403);
    expect((await admin.get('/api/users')).json().users).toHaveLength(2);
  });

  it('sets security headers', async () => {
    const res = await t.app.inject('/api/health');
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });
});

describe('order from an IKEA share link (synthetic list, recorded real catalog data)', () => {
  it('imports, expands sets, aggregates the pick list and prices the order', async () => {
    // 11 lines → 1 line above the free allowance → ₪10 extra fee.
    const o = await createFromList('SYN001', [
      ['20207410', 4], // BERGSBO door ₪245
      ['00214505', 4], // KOMPLEMENT hinge ₪50
      ['59552787', 1], // PAX/BERGSBO set ₪1,235 (5 packages)
      ['39240787', 1], // POÄNG set ₪490 (2 packages)
      ['00394318', 1], // POÄNG cushion ₪195 — also inside the POÄNG set
      ['20522046', 2], // BILLY ₪445
      ['80275887', 1], // KALLAX ₪475
      ['20640200', 3], // DRÖNA ₪29 (market hall)
      ['30160407', 1], // BERGSBO door ₪275 — also inside PAX set
      ['30214504', 2], // KOMPLEMENT hinge ₪70 — also inside PAX set
      ['80458207', 1], // PAX frame ₪545 — also inside PAX set
    ]);
    expect(o.importStatus).toBe('ok');
    const d = await detail(o.id);
    const ikeaTotal = 4 * 245 + 4 * 50 + 1235 + 490 + 195 + 2 * 445 + 475 + 3 * 29 + 275 + 2 * 70 + 545;
    expect(d.totals).toMatchObject({
      ikeaTotal: ikeaTotal * 100,
      itemLines: 11,
      extraFee: 1000,
      serviceFee: 30000,
      total: (ikeaTotal + 300 + 10) * 100,
      packages: 4 + 4 + 5 + 2 + 1 + 2 + 1 + 3 + 1 + 2 + 1,
    });
    expect(d.customerListCode).toBe('SYN001');
    const pick = Object.fromEntries(d.pickLines.map((p) => [p.itemNo, p]));
    expect(pick['00394318']!.qtyRequired).toBe(2); // 1 loose + 1 from the POÄNG set
    expect(pick['30160407']!.qtyRequired).toBe(3); // 1 loose + 2 from PAX set
    expect(pick['30214504']!.qtyRequired).toBe(4);
    expect(pick['80458207']!.qtyRequired).toBe(2);
    expect(pick['20640200']!.locationLabel).toBe('Market hall');
    expect(pick['20522046']!.locationLabel).toBe('00/C');
    expect(d.pickLines.every((p) => p.stockStatus === 'OK')).toBe(true);
    // Store route: market hall first, then self-serve aisles, then staff / warehouse pick-up.
    const kinds = d.pickLines.map((p) => p.locationKind);
    expect(kinds.indexOf('DEPARTMENT')).toBe(0);
    expect(kinds.lastIndexOf('AISLE')).toBeLessThan(kinds.indexOf('STAFF'));
    expect(d.events.map((e) => e.type)).toEqual(['imported', 'created']);
  });

  it('rejects invalid links before touching IKEA', async () => {
    const res = await admin.post('/api/orders', { ...SYNTHETIC_CLIENT, source: { type: 'list', url: 'https://www.ikea.com/us/en/favourites/lists/share/ABC123/' } });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('LIST_WRONG_MARKET');
    expect(t.ikea.requests).toHaveLength(0);
  });

  it('saves the order but marks the import failed when the list does not exist', async () => {
    const res = await admin.post('/api/orders', { ...SYNTHETIC_CLIENT, source: { type: 'list', url: 'NOSUCH' } });
    expect(res.statusCode).toBe(201);
    const d = await detail(res.json().id);
    expect(d.importStatus).toBe('failed');
    expect(d.importError).toMatch(/could not find/i);
    expect(d.events[0]!.type).toBe('import_failed');
  });

  it('survives an IKEA outage and can retry the import later', async () => {
    t.ikea.lists.set('SYN002', [{ itemNo: '20207410', itemQty: '1' }]);
    t.ikea.failMode = { status: 503, times: 10 };
    const res = await admin.post('/api/orders', { ...SYNTHETIC_CLIENT, source: { type: 'list', url: 'SYN002' } });
    expect(res.statusCode).toBe(201);
    const id = res.json().id;
    expect((await detail(id)).importStatus).toBe('failed');
    t.ikea.failMode = null;
    const retry = await admin.post(`/api/orders/${id}/import`, { from: 'customer' });
    expect(retry.statusCode, retry.body).toBe(200);
    expect(retry.json().order.importStatus).toBe('ok');
    expect(retry.json().order.totals.ikeaTotal).toBe(24500);
  });

  it('fails the import of an empty IKEA list with a clear reason', async () => {
    t.ikea.lists.set('EMPTY1', []);
    const res = await admin.post('/api/orders', { ...SYNTHETIC_CLIENT, source: { type: 'list', url: 'EMPTY1' } });
    expect(res.statusCode).toBe(201);
    const d = await detail(res.json().id);
    expect(d).toMatchObject({ importStatus: 'failed', importError: 'This IKEA list is empty.' });
  });

  it('closing an order never leaves a pending stair fee', async () => {
    const o = await createFromList('STAIR1', [['20207410', 1]], { apartmentFloor: 'other', elevator: 'no' });
    let d = await detail(o.id);
    expect(d.totals.final).toBe(false);
    for (const to of ['CONFIRMED', 'PURCHASED', 'DELIVERED'] as const) {
      d = (await admin.post(`/api/orders/${o.id}/status`, { version: d.version, to })).json().order;
    }
    expect(d.totals).toMatchObject({ stairFee: 0, final: true });
  });

  it('reports weight and the longest package from IKEA data', async () => {
    const o = await createFromList('LOG001', [['20207410', 2]]);
    const d = await detail(o.id);
    expect(d.logistics).toMatchObject({ totalWeightKg: 17.2, largest: { itemNo: '20207410', maxSideCm: 203 }, oversized: [], maxPackageSideCm: 220 });
    const s = (await admin.get('/api/settings')).json().settings;
    await admin.put('/api/settings', { ...s, maxPackageSideCm: 200 });
    expect((await detail(o.id)).logistics.oversized.map((x) => x.itemNo)).toEqual(['20207410']);
    await admin.put('/api/settings', s);
  });

  it('marks unknown article numbers as partial instead of failing the order', async () => {
    const o = await createFromList('SYN003', [['20207410', 1], ['99999999', 2]]);
    expect(o.importStatus).toBe('partial');
    const d = await detail(o.id);
    expect(d.items.find((i) => i.itemNo === '99999999')).toMatchObject({ found: false, unitPrice: null });
    expect(d.totals.unpricedLines).toBe(1);
    expect(d.stockIssueCount).toBe(1);
  });
});

describe('order lifecycle', () => {
  it('walks NEW → CONFIRMED → PURCHASED → DELIVERED with history', async () => {
    const o = await createFromList('SYN010', [['20207410', 1]]);
    let d = await detail(o.id);
    for (const to of ['CONFIRMED', 'PURCHASED', 'DELIVERED'] as const) {
      const res = await admin.post(`/api/orders/${o.id}/status`, { version: d.version, to });
      expect(res.statusCode, res.body).toBe(200);
      d = res.json().order;
      expect(d.status).toBe(to);
    }
    expect(d.events.filter((e) => e.type === 'status_changed')).toHaveLength(3);
    const list = (await admin.get('/api/orders?queue=archive')).json();
    expect(list.orders.some((x: { id: string }) => x.id === o.id)).toBe(true);
  });

  it('rejects invalid transitions, missing reasons and stale versions', async () => {
    const o = await createFromList('SYN011', [['20207410', 1]]);
    const d = await detail(o.id);
    const skip = await admin.post(`/api/orders/${o.id}/status`, { version: d.version, to: 'DELIVERED' });
    expect(skip.statusCode).toBe(409);
    expect(skip.json().error.code).toBe('INVALID_TRANSITION');
    const noReason = await admin.post(`/api/orders/${o.id}/status`, { version: d.version, to: 'CANCELLED' });
    expect(noReason.statusCode).toBe(422);
    const ok = await admin.post(`/api/orders/${o.id}/status`, { version: d.version, to: 'CANCELLED', reason: 'Client changed plans (synthetic)' });
    expect(ok.statusCode).toBe(200);
    const stale = await admin.post(`/api/orders/${o.id}/status`, { version: d.version, to: 'NEW', reason: 'reopen' });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('VERSION_CONFLICT');
  });

  it('edits fees, manual total and client data with audit history', async () => {
    const o = await createFromList('SYN012', [['20207410', 2]], { apartmentFloor: '0' }); // ground floor: no stair fee
    let d = await detail(o.id);
    let res = await admin.patch(`/api/orders/${o.id}`, { version: d.version, serviceFee: 20000, manualTotal: 65000, deliveryDate: '2026-12-10' });
    expect(res.statusCode, res.body).toBe(200);
    d = res.json().order;
    expect(d.totals).toMatchObject({ ikeaTotal: 49000, serviceFee: 20000, calculatedTotal: 69000, total: 65000, adjustment: -4000 });
    expect(d.deliveryDate).toBe('2026-12-10');
    const ev = d.events.find((e) => e.type === 'updated')!;
    expect(ev.data).toMatchObject({ changes: { serviceFee: { from: 30000, to: 20000 } } });
    res = await admin.patch(`/api/orders/${o.id}`, { version: d.version, phone: null, email: null });
    expect(res.statusCode).toBe(400);
    res = await admin.patch(`/api/orders/${o.id}`, { version: d.version, phone: '+972 52 000 0000' });
    expect(res.json().order.phoneNormalized).toBe('972520000000');
    res = await admin.patch(`/api/orders/${o.id}`, { version: d.version + 1, manualTotal: null, workingListUrl: 'https://www.ikea.com/il/he/favourites/lists/share/fin001' });
    expect(res.json().order.workingListUrl).toBe('https://www.ikea.com/il/he/favourites/lists/share/FIN001/');
    res = await admin.patch(`/api/orders/${o.id}`, { version: 1, internalNotes: 'x' });
    expect(res.statusCode).toBe(409);
  });

  it('re-checks stock against the required quantity', async () => {
    const o = await createFromList('SYN013', [['20207410', 4], ['00214505', 1]]);
    t.ikea.stockOverrides.set('20207410', 2);
    let res = await admin.post(`/api/orders/${o.id}/availability`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().stockIssues).toBe(1);
    let line = res.json().order.pickLines.find((p: { itemNo: string }) => p.itemNo === '20207410');
    expect(line).toMatchObject({ stock: 2, stockStatus: 'LOW' });
    t.ikea.stockOverrides.set('20207410', 0);
    res = await admin.post(`/api/orders/${o.id}/availability`);
    line = res.json().order.pickLines.find((p: { itemNo: string }) => p.itemNo === '20207410');
    expect(line.stockStatus).toBe('OUT');
    const summary = (await admin.get('/api/orders?queue=new')).json().orders.find((x: { id: string }) => x.id === o.id);
    expect(summary.stockIssueCount).toBe(1);
  });

  it('edits items by article number and keeps picked ticks', async () => {
    const o = await createFromList('SYN014', [['20207410', 1], ['20522046', 1]]);
    let d = await detail(o.id);
    const billy = d.pickLines.find((p) => p.itemNo === '20522046')!;
    expect((await admin.patch(`/api/orders/${o.id}/pick-lines/${billy.id}`, { picked: true })).statusCode).toBe(200);
    const res = await admin.put(`/api/orders/${o.id}/items`, { items: [{ itemNo: '20522046', qty: 3 }, { itemNo: '59552787', qty: 1 }] });
    expect(res.statusCode, res.body).toBe(200);
    d = res.json().order;
    expect(d.items.map((i) => [i.itemNo, i.qty])).toEqual([['20522046', 3], ['59552787', 1]]);
    expect(d.pickLines.find((p) => p.itemNo === '20522046')!.picked).toBe(true);
    expect(d.pickLines.find((p) => p.itemNo === '80458207')).toBeTruthy(); // PAX children fetched in a second call
    const bad = await admin.put(`/api/orders/${o.id}/items`, { items: [{ itemNo: '123', qty: 1 }] });
    expect(bad.statusCode).toBe(400);
  });

  it('creates orders from article numbers and validates them', async () => {
    const bad = await admin.post('/api/orders', { ...SYNTHETIC_CLIENT, source: { type: 'items', text: 'not a number' } });
    expect(bad.statusCode).toBe(422);
    const ok = await admin.post('/api/orders', { ...SYNTHETIC_CLIENT, source: { type: 'items', text: '202.074.10 x2\ns595.527.87' } });
    expect(ok.statusCode).toBe(201);
    expect((await detail(ok.json().id)).totals.ikeaTotal).toBe(2 * 24500 + 123500);
  });

  it('flags possible duplicates by list code or phone', async () => {
    const a = await createFromList('DUP001', [['20207410', 1]]);
    const b = await createFromList('DUP001', [['20207410', 1]]);
    const d = await detail(b.id);
    expect(d.duplicates.map((x) => x.id)).toContain(a.id);
  });
});

describe('queues, search and export', () => {
  it('searches by name, phone digits and order number', async () => {
    const res = await admin.post('/api/orders', { clientName: 'Zelda Searchable', phone: '054-777-8899', address: 'Search St', source: { type: 'none' } });
    const { number } = res.json();
    const byName = (await admin.get('/api/orders?queue=all&q=zelda')).json();
    expect(byName.orders).toHaveLength(1);
    const byPhone = (await admin.get('/api/orders?queue=all&q=0547778899')).json();
    expect(byPhone.orders[0].number).toBe(number);
    const byNumber = (await admin.get(`/api/orders?queue=all&q=%23${number}`)).json();
    expect(byNumber.orders[0].number).toBe(number);
    const wildcard = (await admin.get('/api/orders?queue=all&q=%25')).json();
    expect(wildcard.orders).toHaveLength(0);
    expect(byName.counts.all).toBeGreaterThan(byName.counts.new - 1);
  });

  it('exports CSV with formula injection neutralized', async () => {
    await admin.post('/api/orders', { clientName: '=cmd|calc', phone: '050-111-2222', address: 'CSV St', source: { type: 'none' } });
    const res = await admin.get('/api/orders/export.csv?queue=all');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.body).toContain("'=cmd|calc");
    expect(res.body.split('\r\n')[0]).toContain('Order,Status,Created');
  });

  it('validates query parameters', async () => {
    expect((await admin.get('/api/orders?queue=bogus')).statusCode).toBe(400);
    expect((await admin.get('/api/orders/not-a-uuid')).statusCode).toBe(404);
  });
});

describe('settings', () => {
  it('applies new pricing to new orders only', async () => {
    const before = await createFromList('SET001', [['20207410', 1]]);
    const s = (await admin.get('/api/settings')).json().settings;
    const res = await admin.put('/api/settings', { ...s, serviceFeeDefault: 25000, freeItemLines: 0, extraItemFee: 500 });
    expect(res.statusCode, res.body).toBe(200);
    const after = await createFromList('SET002', [['20207410', 1]]);
    expect((await detail(before.id)).totals).toMatchObject({ serviceFee: 30000, extraFee: 0 });
    expect((await detail(after.id)).totals).toMatchObject({ serviceFee: 25000, extraFee: 500 });
    expect((await admin.put('/api/settings', { ...s, defaultStoreId: '999' })).statusCode).toBe(400);
    await admin.put('/api/settings', s);
  });
});
