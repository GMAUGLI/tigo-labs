import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ProductListData } from '../../src/server/ikea/schemas';

const DIR = join(import.meta.dirname, '..', 'fixtures', 'ikea');

/** Real IKEA item-meta-data responses (public catalog), one file per article, recorded by scripts/record-ikea-fixtures.ts. */
export function loadItemFixture(storeId: string, itemNo: string): ProductListData | null {
  try {
    return JSON.parse(readFileSync(join(DIR, `store-${storeId}`, `${itemNo}.json`), 'utf8')).productListData;
  } catch {
    return null;
  }
}

export function recordedItems(storeId = '613'): string[] {
  return readdirSync(join(DIR, `store-${storeId}`)).map((f) => f.replace('.json', ''));
}

/** Merges per-item responses the way IKEA answers a multi-item request (unknown items are simply absent). */
export function mergedFixture(storeId: string, itemNos: string[], mutate?: (d: ProductListData) => void): ProductListData {
  const out: ProductListData = { storeId, communications: [], salesPrices: [], availabilities: [], salesLocations: [] };
  for (const n of itemNos) {
    const d = loadItemFixture(storeId, n);
    if (!d) continue;
    out.communications.push(...d.communications);
    out.salesPrices.push(...d.salesPrices);
    out.availabilities.push(...d.availabilities);
    out.salesLocations.push(...d.salesLocations);
  }
  mutate?.(out);
  return structuredClone(out);
}

/** Overrides cash & carry stock for an article in a merged response (synthetic stock scenarios). */
export function setStock(data: ProductListData, storeId: string, itemNo: string, quantity: number) {
  for (const a of data.availabilities) {
    if (a.itemKey.itemNo === itemNo && a.classUnitKey.classUnitCode === storeId) {
      const cc = (a.buyingOption ??= {}).cashCarry ?? (a.buyingOption.cashCarry = {});
      (cc.availability ??= {}).quantity = quantity;
    }
  }
}
