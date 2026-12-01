/**
 * Live contract tests against the real IKEA Israel endpoints (no personal data:
 * public catalog numbers and a non-existent share code). Run on demand:
 *   npm run test:live            (behind a proxy add NODE_USE_ENV_PROXY=1)
 * Optional: TEST_IKEA_LIST_CODE=<share code of a synthetic test list> to check a real shared list end to end.
 */
import { describe, expect, it } from 'vitest';
import { IkeaClient } from '../../src/server/ikea/client';
import { buildOrderContent, indexProductData, missingChildNumbers } from '../../src/server/ikea/mapper';
import { IL_STORES } from '../../src/shared/stores';

const ikea = new IkeaClient({ apiBase: 'https://api.commerce.ikea.com', retailUnit: 'il', language: 'he', timeoutMs: 20_000, maxRetries: 2 });
const STORE = '613';

describe('live IKEA Israel contract', () => {
  it('answers LIST_NOT_FOUND for an unknown share code', async () => {
    await expect(ikea.getSharedList('ZZ0000')).rejects.toMatchObject({ code: 'LIST_NOT_FOUND' });
  });

  it('returns names, prices, packages, stock and locations for catalog items', async () => {
    const lines = [
      { itemNo: '20207410', qty: 4 }, // BERGSBO door
      { itemNo: '59552787', qty: 1 }, // PAX/BERGSBO combination
      { itemNo: '39240787', qty: 1 }, // POÄNG combination
      { itemNo: '20640200', qty: 2 }, // DRÖNA (market hall)
    ];
    const meta = indexProductData(await ikea.getItemsMeta(STORE, lines.map((l) => l.itemNo)), STORE);
    const missing = missingChildNumbers(meta);
    expect(missing.length).toBeGreaterThan(0);
    for (const [k, v] of indexProductData(await ikea.getItemsMeta(STORE, missing), STORE)) meta.set(k, v);

    for (const l of lines) {
      const m = meta.get(l.itemNo);
      expect(m, `item ${l.itemNo} missing — discontinued? update the live test`).toBeTruthy();
      expect(m!.regularPrice).toBeGreaterThan(0);
      expect(m!.stock === null || m!.stock >= 0).toBe(true);
    }
    expect(meta.get('59552787')!.children.length).toBeGreaterThanOrEqual(2);
    const { items, pickLines } = buildOrderContent(lines, meta);
    expect(items.every((i) => i.found)).toBe(true);
    expect(items.find((i) => i.itemNo === '59552787')!.packagesPerUnit).toBe(meta.get('59552787')!.packages);
    expect(pickLines.some((p) => p.location.kind === 'AISLE')).toBe(true);
    expect(pickLines.some((p) => p.location.kind === 'STAFF')).toBe(true);
    expect(pickLines.find((p) => p.itemNo === '20640200')!.location.label).toBe('Market hall');
  });

  it('keeps the configured store list in sync with IKEA', async () => {
    const res = await fetch('https://www.ikea.com/il/he/meta-data/informera/stores-detailed.json');
    expect(res.ok).toBe(true);
    const stores = (await res.json()) as { id: string; displayName: string }[];
    const live = new Map(stores.map((s) => [s.id, s.displayName]));
    for (const s of IL_STORES) expect(live.get(s.id), `store ${s.id}`).toBe(s.nameHe);
  });

  it.skipIf(!process.env.TEST_IKEA_LIST_CODE)('loads the synthetic test list end to end', async () => {
    const lines = await ikea.getSharedList(process.env.TEST_IKEA_LIST_CODE!);
    expect(lines.length).toBeGreaterThan(0);
    const meta = indexProductData(await ikea.getItemsMeta(STORE, lines.map((l) => l.itemNo)), STORE);
    const { items } = buildOrderContent(lines, meta);
    expect(items.length).toBe(lines.length);
  });
});
