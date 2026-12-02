import { describe, expect, it } from 'vitest';
import { buildClientMessage, type ClientMessageInput } from '../../src/shared/message';
import { computeTotals, DEFAULT_PRICING } from '../../src/shared/pricing';

const base = (over: Partial<ClientMessageInput> = {}): ClientMessageInput => ({
  number: 1042,
  totals: computeTotals({
    lines: Array.from({ length: 12 }, () => ({ qty: 1, unitPrice: 20000, packagesPerUnit: 1 })),
    serviceFee: 30000,
    manualTotal: null,
    rules: DEFAULT_PRICING,
  }),
  storeName: 'Eshtaol',
  deliveryDate: null,
  deliveryTimeText: '9:00–11:00 PM',
  availabilityCheckedAt: '2026-12-01T19:30:00.000Z',
  pickLines: [{ itemNo: '20207410', name: 'BERGSBO', qtyRequired: 4, stock: 15, stockStatus: 'OK' }],
  workingListUrl: null,
  customerListUrl: 'https://www.ikea.com/il/he/favourites/lists/share/TEST01/',
  businessName: 'The IKEA Guy',
  roundingStep: 5000,
  ...over,
});

describe('client message', () => {
  it('shows a breakdown that adds up to the total', () => {
    const text = buildClientMessage(base());
    expect(text).toContain('Order #1042');
    expect(text).toContain('IKEA items: ₪2,400');
    expect(text).toContain('Delivery: ₪300');
    expect(text).toContain('Extra items fee: ₪20');
    expect(text).toContain('Total: ₪2,720');
    expect(text).toContain('All items are currently available at IKEA Eshtaol.');
    expect(text).toContain('Availability checked: 1 Dec 2026, 21:30'); // Asia/Jerusalem
    expect(text).toContain('Your submitted IKEA list:');
    expect(text).not.toContain('Delivery time'); // no date confirmed yet
  });

  it('keeps the extra fee and shows a discount line when a manual total is set (Stable hid the fee)', () => {
    const totals = { ...base().totals };
    const manual = computeTotals({
      lines: Array.from({ length: 12 }, () => ({ qty: 1, unitPrice: 20000, packagesPerUnit: 1 })),
      serviceFee: 30000,
      manualTotal: 270000,
      rules: DEFAULT_PRICING,
    });
    expect(totals.total).toBe(272000);
    const text = buildClientMessage(base({ totals: manual }));
    expect(text).toContain('Extra items fee: ₪20');
    expect(text).toContain('Discount: −₪20');
    expect(text).toContain('Total: ₪2,700');
  });

  it('lists out-of-stock and low-stock articles separately and once', () => {
    const text = buildClientMessage(
      base({
        pickLines: [
          { itemNo: '20207410', name: 'BERGSBO', qtyRequired: 4, stock: 0, stockStatus: 'OUT' },
          { itemNo: '00214505', name: 'KOMPLEMENT', qtyRequired: 6, stock: 2, stockStatus: 'LOW' },
          { itemNo: '20522046', name: 'BILLY', qtyRequired: 1, stock: 70, stockStatus: 'OK' },
        ],
      }),
    );
    expect(text).toContain('Currently OUT OF STOCK at IKEA Eshtaol:\n- BERGSBO — 202.074.10');
    expect(text).toContain('Limited stock at IKEA Eshtaol:\n- KOMPLEMENT — 002.145.05 — only 2 available, requested 6');
    expect(text).toContain('No changes will be made without your approval.');
    expect(text).not.toContain('BILLY');
    expect(text).not.toContain('All items are currently available');
  });

  it('uses the final list, payment instructions and round-up suggestion once confirmed', () => {
    const text = buildClientMessage(
      base({ deliveryDate: '2026-12-03', workingListUrl: 'https://www.ikea.com/il/he/favourites/lists/share/FINAL1/' }),
    );
    expect(text).toContain('IKEA shopping date confirmed: 3 Dec 2026.');
    expect(text).toContain('Delivery time: 9:00–11:00 PM');
    expect(text).toContain('Final IKEA shopping list:\nhttps://www.ikea.com/il/he/favourites/lists/share/FINAL1/');
    expect(text).toContain('Payment: ₪2,720 cash upon delivery.');
    expect(text).toContain('round it up to ₪2,750');
    expect(text).not.toContain('Your submitted IKEA list');
  });

  it('omits the round-up line when the total is already round', () => {
    const totals = computeTotals({ lines: [{ qty: 1, unitPrice: 70000, packagesPerUnit: 1 }], serviceFee: 30000, manualTotal: null, rules: DEFAULT_PRICING });
    const text = buildClientMessage(base({ totals, workingListUrl: 'https://www.ikea.com/il/he/favourites/lists/share/FINAL1/' }));
    expect(text).toContain('Payment: ₪1,000 cash');
    expect(text).not.toContain('round it up');
  });
});
