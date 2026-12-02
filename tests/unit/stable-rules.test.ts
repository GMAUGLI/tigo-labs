/**
 * Business rules ported from TIGO Stable's Apps Script (Pricing.gs, StairSmoke_ReadOnly.gs,
 * IkeaProducts.gs, ClientSummary.gs). Expected values are taken from Stable's own tests.
 */
import { describe, expect, it } from 'vitest';
import { IkeaClient } from '../../src/server/ikea/client';
import {
  buildOrderContent,
  computeLogistics,
  indexProductData,
  packageLogistics,
  packagesPerUnit,
  stockStatus,
} from '../../src/server/ikea/mapper';
import { buildClientMessage, type ClientMessageInput } from '../../src/shared/message';
import {
  computeTotals,
  DEFAULT_PRICING,
  effectiveStairFee,
  standardStairFee,
  type ApartmentFloor,
  type ElevatorAnswer,
} from '../../src/shared/pricing';
import { mergedFixture, recordedItems } from '../helpers/fixtures';

const R = DEFAULT_PRICING;

describe('stair carrying fee (Stable testStairPricingReadOnly)', () => {
  // The same 8 cases as Stable's smoke test, in agorot.
  it.each<[ApartmentFloor | null, ElevatorAnswer | null, number | null]>([
    ['1', 'no', 2000],
    ['2', 'no', 7000],
    ['3', 'no', 12000],
    ['4', 'no', 17000],
    ['4', 'yes', 0],
    ['0', null, 0],
    ['1', 'unsure', null],
    ['10+', 'no', null],
  ])('floor %s, elevator %s → %s', (floor, elevator, expected) => {
    expect(standardStairFee(floor, elevator, R)).toBe(expected);
  });

  it('never invents a charge', () => {
    expect(standardStairFee('other', 'no', R)).toBeNull();
    expect(standardStairFee(null, 'no', R)).toBeNull();
    expect(standardStairFee('3', null, R)).toBeNull();
    expect(standardStairFee(null, 'yes', R)).toBe(0);
  });

  it('reproduces Stable’s totals ₪4506 / ₪4456 / ₪4336 and protects manual overrides', () => {
    // IKEA 3926 + service 300 + extra 110 (21 positions) + stairs (4th floor, no elevator)
    const lines = [{ qty: 1, unitPrice: 392_600, packagesPerUnit: 1 }, ...Array.from({ length: 20 }, () => ({ qty: 1, unitPrice: 0, packagesPerUnit: 1 }))];
    const total = (override: number | null) =>
      computeTotals({
        lines,
        serviceFee: 30_000,
        manualTotal: null,
        stairFee: effectiveStairFee({ override, floor: '4', elevator: 'no', closed: false, rules: R }),
        rules: R,
      });
    expect(total(null)).toMatchObject({ extraFee: 11_000, stairFee: 17_000, total: 450_600, final: true });
    expect(total(12_000).total).toBe(445_600); // operator's override is kept
    expect(total(0).total).toBe(433_600); // explicit 0 = waived, not "unknown"
  });

  it('keeps the total pending while the stair fee is undecided, except for closed orders', () => {
    const lines = [{ qty: 1, unitPrice: 10_000, packagesPerUnit: 1 }];
    const open = effectiveStairFee({ override: null, floor: '10+', elevator: 'no', closed: false, rules: R });
    const closed = effectiveStairFee({ override: null, floor: '10+', elevator: 'no', closed: true, rules: R });
    expect(open).toBeNull();
    expect(closed).toBe(0); // never back-charge delivered or cancelled orders
    expect(computeTotals({ lines, serviceFee: 30_000, manualTotal: null, stairFee: open, rules: R }).final).toBe(false);
  });
});

const STORE = '613';
const all = () => indexProductData(mergedFixture(STORE, recordedItems()), STORE);

describe('IKEA parsing rules from Stable v3', () => {
  it('expands nested combinations recursively with total demand per article', () => {
    const meta = all();
    // Synthetic nested set: a "room" set containing the PAX/BERGSBO set twice and one POÄNG set.
    meta.set('99000001', {
      ...meta.get('59552787')!,
      itemNo: '99000001',
      name: 'TEST ROOM',
      children: [
        { itemNo: '59552787', qty: 2 },
        { itemNo: '39240787', qty: 1 },
      ],
    });
    const { pickLines } = buildOrderContent([{ itemNo: '99000001', qty: 1 }, { itemNo: '30160407', qty: 1 }], meta);
    const req = Object.fromEntries(pickLines.map((p) => [p.itemNo, p.qtyRequired]));
    expect(req).toEqual({ '80458207': 2, '30160407': 5, '30214504': 4, '81305807': 1, '00394318': 1 });
    expect(pickLines.find((p) => p.itemNo === '80458207')!.parents).toEqual(['99000001']);
    expect(packagesPerUnit(meta.get('99000001')!, meta)).toBe(2 * 5 + 2);
  });

  it('rejects cyclic combinations instead of looping', () => {
    const meta = all();
    const pax = meta.get('59552787')!;
    meta.set('59552787', { ...pax, children: [...pax.children, { itemNo: '59552787', qty: 1 }] });
    expect(() => buildOrderContent([{ itemNo: '59552787', qty: 1 }], meta)).toThrow(/Cyclic IKEA combination/);
  });

  it('treats conflicting regular prices as unknown and ignores other markets', () => {
    const data = mergedFixture(STORE, ['20207410']);
    const row = data.salesPrices[0]!;
    data.salesPrices.push({ ...row, salesPrices: [{ ...row.salesPrices[0]!, priceInclTax: 199 }] });
    expect(indexProductData(data, STORE).get('20207410')!.regularPrice).toBeNull();
    const foreign = mergedFixture(STORE, ['20207410']);
    foreign.salesPrices[0]!.classUnitKey = { classUnitType: 'RU', classUnitCode: 'SE' };
    expect(indexProductData(foreign, STORE).get('20207410')!.regularPrice).toBeNull();
  });

  it('marks items not sold as cash & carry as out of stock', () => {
    const data = mergedFixture(STORE, ['20207410']);
    for (const a of data.availabilities) if (a.classUnitKey.classUnitCode === STORE) a.availableForCashCarry = false;
    expect(stockStatus(indexProductData(data, STORE).get('20207410'), 1)).toBe('OUT');
  });

  it('reads package weight and longest side from real IKEA data', () => {
    const door = all().get('20207410')!; // BERGSBO door: one package 203 × 50 × 3 cm, 8.60 kg
    expect(door.maxSideMm).toBe(2030);
    expect(door.unitWeightG).toBe(8600);
    expect(packageLogistics([{ type: 'WEIGHT', valueMetric: '5', unitMetric: 'kg', packNo: 1 }], 2).unitWeightG).toBeNull();
  });

  it('flags packages longer than the vehicle limit and sums weight only when complete', () => {
    const lines = [
      { itemNo: '20207410', name: 'BERGSBO', qtyRequired: 4, unitWeightG: 8600, maxSideMm: 2030 },
      { itemNo: '80458207', name: 'PAX', qtyRequired: 1, unitWeightG: 40_000, maxSideMm: 2400 },
    ];
    const l = computeLogistics(lines, 220);
    expect(l.totalWeightKg).toBe(74.4);
    expect(l.largest).toMatchObject({ itemNo: '80458207', maxSideCm: 240 });
    expect(l.oversized.map((o) => o.itemNo)).toEqual(['80458207']);
    expect(computeLogistics([...lines, { itemNo: 'x', name: 'x', qtyRequired: 1, unitWeightG: null, maxSideMm: null }], 220).totalWeightKg).toBeNull();
  });

  it('refuses metadata for a different store', async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ productListData: { ...mergedFixture(STORE, ['20207410']), storeId: '206' } }), { status: 200 })) as typeof fetch;
    const client = new IkeaClient({ apiBase: 'https://ikea.test', retailUnit: 'il', language: 'he', timeoutMs: 1000, maxRetries: 0, fetchImpl });
    await expect(client.getItemsMeta(STORE, ['20207410'])).rejects.toMatchObject({ code: 'UPSTREAM_CONTRACT' });
  });
});

describe('client message (Stable ClientSummary.gs behaviour)', () => {
  const base = (over: Partial<ClientMessageInput> = {}): ClientMessageInput => ({
    number: 77,
    totals: computeTotals({ lines: [{ qty: 1, unitPrice: 100_000, packagesPerUnit: 1 }], serviceFee: 30_000, manualTotal: null, stairFee: 17_000, rules: R }),
    storeName: 'Eshtaol',
    deliveryDate: null,
    deliveryTimeText: '9:00–11:00 PM',
    availabilityCheckedAt: null,
    pickLines: [{ itemNo: '20207410', name: 'BERGSBO', qtyRequired: 1, stock: 15, stockStatus: 'OK' }],
    apartmentFloor: '4',
    stairFeeStandard: 17_000,
    workingListUrl: null,
    customerListUrl: null,
    businessName: 'The IKEA Guy',
    roundingStep: 5_000,
    ...over,
  });

  it('shows the stair line with the level count', () => {
    const text = buildClientMessage(base());
    expect(text).toContain('Stair carrying (4 levels): ₪170');
    expect(text).toContain('Total: ₪1,470');
  });

  it('labels a manual stair fee without a level count', () => {
    const totals = computeTotals({ lines: [{ qty: 1, unitPrice: 100_000, packagesPerUnit: 1 }], serviceFee: 30_000, manualTotal: null, stairFee: 12_000, rules: R });
    expect(buildClientMessage(base({ totals }))).toContain('Stair carrying: ₪120');
  });

  it('never quotes a partial total', () => {
    const pendingStairs = computeTotals({ lines: [{ qty: 1, unitPrice: 100_000, packagesPerUnit: 1 }], serviceFee: 30_000, manualTotal: null, stairFee: null, rules: R });
    const text = buildClientMessage(base({ totals: pendingStairs, workingListUrl: 'https://www.ikea.com/il/he/favourites/lists/share/FIN001/' }));
    expect(text).toContain('Stair carrying: pending confirmation');
    expect(text).toContain('Total: pending');
    expect(text).toContain('Payment: cash upon delivery.');
    expect(text).not.toContain('round it up');
    const noPrice = computeTotals({ lines: [{ qty: 1, unitPrice: null, packagesPerUnit: 1 }], serviceFee: 30_000, manualTotal: null, stairFee: 0, rules: R });
    expect(buildClientMessage(base({ totals: noPrice }))).toContain('IKEA items: pending confirmation');
  });

  it('distinguishes requested, rescheduled, flexible and confirmed dates', () => {
    expect(buildClientMessage(base({ requestedDate: '2026-12-10' }))).toContain('Preferred IKEA shopping date: 10 Dec 2026 — pending confirmation.');
    expect(buildClientMessage(base({ requestedDate: '2026-12-10', shoppingDateFlag: 'NEEDS_RESCHEDULE' }))).toContain(
      'Preferred IKEA shopping date: 10 Dec 2026.\nThis date needs to be rescheduled.',
    );
    expect(buildClientMessage(base({ shoppingDateFlag: 'FLEXIBLE' }))).toContain('IKEA shopping date: flexible.');
    const confirmed = buildClientMessage(base({ requestedDate: '2026-12-10', deliveryDate: '2026-12-11' }));
    expect(confirmed).toContain('IKEA shopping date confirmed: 11 Dec 2026.');
    expect(confirmed).not.toContain('Preferred');
  });

  it('uses Stable’s final-list wording and leaves stock out of it', () => {
    const text = buildClientMessage(
      base({
        workingListUrl: 'https://www.ikea.com/il/he/favourites/lists/share/FIN001/',
        pickLines: [{ itemNo: '20207410', name: 'BERGSBO', qtyRequired: 4, stock: 0, stockStatus: 'OUT' }],
      }),
    );
    expect(text).toContain('This final list reflects the items included in your order.');
    expect(text).toContain('Online availability may differ from items physically found in store.');
    expect(text).not.toContain('OUT OF STOCK');
  });

  it('reports a failed check, unknown availability and set-level problems', () => {
    expect(buildClientMessage(base({ importStatus: 'failed' }))).toContain('I could not complete the automatic IKEA availability check.');
    const text = buildClientMessage(
      base({
        pickLines: [{ itemNo: '20207410', name: 'BERGSBO', qtyRequired: 1, stock: null, stockStatus: 'UNKNOWN' }],
        items: [{ itemNo: '59552787', name: 'PAX / BERGSBO', qty: 3, setStock: 1, setStockStatus: 'LOW' }],
      }),
    );
    expect(text).toContain('Some items need confirmation at IKEA Eshtaol:\n- BERGSBO — 202.074.10 — availability unknown / check in store');
    expect(text).toContain('- PAX / BERGSBO — s595.527.87 (set) — only 1 available, requested 3');
  });
});
