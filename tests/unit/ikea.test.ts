import { describe, expect, it } from 'vitest';
import { IkeaClient, IkeaError } from '../../src/server/ikea/client';
import { buildOrderContent, indexProductData, missingChildNumbers, packagesPerUnit, resolveLocation } from '../../src/server/ikea/mapper';
import { mergedFixture, recordedItems, setStock } from '../helpers/fixtures';

const STORE = '613';
const all = () => indexProductData(mergedFixture(STORE, recordedItems()), STORE);

describe('mapper on recorded IKEA data', () => {
  it('indexes names, Hebrew descriptions, prices, stock and images', () => {
    const m = all().get('20207410')!;
    expect(m).toMatchObject({ itemType: 'ART', name: 'BERGSBO', regularPrice: 24500, packages: 1 });
    expect(m.description).toContain('דלת');
    expect(m.description).not.toMatch(/[‎‏]/);
    expect(m.stock).toBeGreaterThanOrEqual(0);
    expect(m.imageUrl).toMatch(/^https:\/\/www\.ikea\.com\/.+\?f=s$/);
  });

  it('counts combination packages from children, matching IKEA’s own figure', () => {
    const meta = all();
    const pax = meta.get('59552787')!;
    expect(pax.itemType).toBe('SPR');
    expect(pax.children).toEqual([
      { itemNo: '80458207', qty: 1 },
      { itemNo: '30160407', qty: 2 },
      { itemNo: '30214504', qty: 2 },
    ]);
    expect(packagesPerUnit(pax, meta)).toBe(5);
    expect(pax.packages).toBe(5);
    expect(packagesPerUnit(meta.get('39240787')!, meta)).toBe(2);
  });

  it('reports combination children that still need to be fetched', () => {
    const onlyParents = indexProductData(mergedFixture(STORE, ['59552787', '20207410']), STORE);
    expect(missingChildNumbers(onlyParents).sort()).toEqual(['30160407', '30214504', '80458207']);
  });

  it('formats store locations', () => {
    expect(resolveLocation([{ type: 'AISLE_AND_BIN', division: 'SELF_SERVE', aisleAndBin: { aisle: '14', bin: 'D' } }])).toEqual({
      kind: 'AISLE',
      label: '14/D',
      aisle: '14',
      bin: 'D',
    });
    expect(resolveLocation([{ type: 'CONTACT_STAFF', division: 'WAREHOUSE' }]).kind).toBe('STAFF');
    expect(resolveLocation([{ type: 'CONTACT_STAFF', division: 'MARKET_HALL' }])).toMatchObject({ kind: 'DEPARTMENT', label: 'Market hall' });
    expect(resolveLocation([]).kind).toBe('NONE');
    expect(
      resolveLocation([
        { type: 'CONTACT_STAFF', division: 'WAREHOUSE', recommendationRank: 2 },
        { type: 'AISLE_AND_BIN', aisleAndBin: { aisle: '3', bin: 'A' }, recommendationRank: 1 },
      ]).label,
    ).toBe('3/A');
  });

  it('builds items and an aggregated, location-sorted pick list', () => {
    // Synthetic order: a POÄNG set + its cushion bought separately + a PAX set + loose hinges + an unknown number.
    const lines = [
      { itemNo: '39240787', qty: 1 },
      { itemNo: '00394318', qty: 1 },
      { itemNo: '59552787', qty: 2 },
      { itemNo: '30214504', qty: 1 },
      { itemNo: '99999999', qty: 3 },
    ];
    const { items, pickLines } = buildOrderContent(lines, all());
    expect(items.map((i) => [i.itemNo, i.found, i.unitPrice])).toEqual([
      ['39240787', true, 49000],
      ['00394318', true, 19500],
      ['59552787', true, 123500],
      ['30214504', true, 7000],
      ['99999999', false, null],
    ]);
    const req = Object.fromEntries(pickLines.map((p) => [p.itemNo, p.qtyRequired]));
    expect(req).toMatchObject({ '00394318': 2, '81305807': 1, '80458207': 2, '30160407': 4, '30214504': 5, '99999999': 3 });
    expect(pickLines.find((p) => p.itemNo === '00394318')!.parents).toEqual(['39240787']);
    // No market-hall items here, so self-serve aisles (aisle/bin order) come first; unknown items last.
    expect(pickLines[0]!.location.kind).toBe('AISLE');
    expect(pickLines.at(-1)).toMatchObject({ itemNo: '99999999', stockStatus: 'UNKNOWN', location: { kind: 'NONE' } });
  });

  it('flags stock against the required quantity, not just > 0', () => {
    const data = mergedFixture(STORE, ['20207410']);
    setStock(data, STORE, '20207410', 3);
    const low = buildOrderContent([{ itemNo: '20207410', qty: 4 }], indexProductData(data, STORE)).pickLines[0]!;
    expect(low).toMatchObject({ stockStatus: 'LOW', stock: 3 });
    setStock(data, STORE, '20207410', 0);
    const out = buildOrderContent([{ itemNo: '20207410', qty: 4 }], indexProductData(data, STORE)).pickLines[0]!;
    expect(out.stockStatus).toBe('OUT');
  });
});

function fakeFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: string[] = [];
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push(String(url));
    return handler(String(url), init ?? {});
  }) as typeof fetch;
  return { fn, calls };
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const client = (fetchImpl: typeof fetch, over: Partial<ConstructorParameters<typeof IkeaClient>[0]> = {}) =>
  new IkeaClient({ apiBase: 'https://ikea.test', retailUnit: 'il', language: 'he', timeoutMs: 200, maxRetries: 2, fetchImpl, ...over });

describe('IKEA HTTP client', () => {
  it('loads a shared list and merges duplicate lines', async () => {
    const f = fakeFetch((url, init) => {
      expect(url).toBe('https://ikea.test/il/he/favourites/api/purchase-code/get');
      expect(JSON.parse(String(init.body))).toEqual({ inStorePurchaseCode: 'TEST01' });
      return json(200, { results: [{ itemNo: '20207410', itemQty: '2' }, { itemNo: 59552787, itemQty: 1 }, { itemNo: '20207410', itemQty: '1' }] });
    });
    expect(await client(f.fn).getSharedList('TEST01')).toEqual([
      { itemNo: '20207410', qty: 3 },
      { itemNo: '59552787', qty: 1 },
    ]);
  });

  it('maps an unknown share code to LIST_NOT_FOUND without retrying (real API: HTTP 400, body status 404)', async () => {
    const real = fakeFetch(() => json(400, { status: 404, error: { type: 'unknown', message: 'Not Found' } }));
    await expect(client(real.fn).getSharedList('NOPE00')).rejects.toMatchObject({ code: 'LIST_NOT_FOUND' });
    expect(real.calls).toHaveLength(1);
    const plain = fakeFetch(() => json(404, {}));
    await expect(client(plain.fn).getSharedList('NOPE00')).rejects.toMatchObject({ code: 'LIST_NOT_FOUND' });
    const validation = fakeFetch(() => json(422, { status: 422, error: { type: 'validation', message: 'Validation error' } }));
    await expect(client(validation.fn).getSharedList('')).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('retries 5xx and 429 with backoff, then succeeds', async () => {
    let n = 0;
    const f = fakeFetch(() => (++n < 3 ? json(n === 1 ? 503 : 429, {}) : json(200, { results: [] })));
    expect(await client(f.fn).getSharedList('TEST01')).toEqual([]);
    expect(f.calls).toHaveLength(3);
  });

  it('gives up after max retries with UPSTREAM_UNAVAILABLE', async () => {
    const f = fakeFetch(() => json(502, {}));
    await expect(client(f.fn, { maxRetries: 1 }).getSharedList('TEST01')).rejects.toMatchObject({ code: 'UPSTREAM_UNAVAILABLE' });
    expect(f.calls).toHaveLength(2);
  });

  it('times out slow responses', async () => {
    const f = fakeFetch(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    );
    await expect(client(f.fn, { maxRetries: 0, timeoutMs: 50 }).getSharedList('TEST01')).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('detects contract changes instead of silently producing wrong data', async () => {
    const f = fakeFetch(() => json(200, { items: [] }));
    const err = await client(f.fn).getSharedList('TEST01').catch((e) => e);
    expect(err).toBeInstanceOf(IkeaError);
    expect(err.code).toBe('UPSTREAM_CONTRACT');
    const bad = fakeFetch(() => json(200, { results: [{ itemNo: 'abc', itemQty: '1' }] }));
    await expect(client(bad.fn).getSharedList('TEST01')).rejects.toMatchObject({ code: 'UPSTREAM_CONTRACT' });
  });

  it('batches item metadata in chunks of 80 and merges the result', async () => {
    const f = fakeFetch((url) => {
      const items = /items\/([^/]+)\//.exec(url)![1]!.split(',');
      return json(200, { productListData: mergedFixture('613', items.filter((i) => i === '20207410')) });
    });
    const numbers = ['20207410', ...Array.from({ length: 170 }, (_, i) => String(10000000 + i))];
    const data = await client(f.fn).getItemsMeta('613', numbers);
    expect(f.calls).toHaveLength(3);
    expect(data.communications).toHaveLength(1);
    await expect(client(f.fn).getItemsMeta('6/13', ['20207410'])).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});
