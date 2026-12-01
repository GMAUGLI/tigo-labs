/**
 * Records real IKEA item-meta-data responses (public catalog data, no personal
 * data) for the replay server used in integration tests.
 * Usage: NODE_USE_ENV_PROXY=1 tsx scripts/record-ikea-fixtures.ts 613 20207410 59552787 ...
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [storeId = '613', ...items] = process.argv.slice(2);
const dir = join('tests', 'fixtures', 'ikea', `store-${storeId}`);
mkdirSync(dir, { recursive: true });
const queue = [...items];
const seen = new Set<string>();
while (queue.length) {
  const itemNo = queue.shift()!;
  if (seen.has(itemNo)) continue;
  seen.add(itemNo);
  const url = `https://api.commerce.ikea.com/il/he/favourites/api/item-meta-data/stores/${storeId}/items/${itemNo}/`;
  const res = await fetch(url, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`${itemNo}: HTTP ${res.status}`);
  const body = await res.json();
  writeFileSync(join(dir, `${itemNo}.json`), JSON.stringify(body, null, 1) + '\n');
  for (const c of body.productListData.communications) for (const ch of c.childItems ?? []) queue.push(ch.itemKey.itemNo);
  console.log('recorded', itemNo, body.productListData.communications[0]?.localisedCommunications?.[0]?.productName);
}
