import { describe, expect, it } from 'vitest';
import { formatILS, parseShekelInput, shekelsToAgorot } from '../../src/shared/money';
import { computeExtraFee, computeTotals, DEFAULT_PRICING, roundUpSuggestion } from '../../src/shared/pricing';
import { canTransition, QUEUES, transitionNeedsReason } from '../../src/shared/status';
import { normalizePhone, telLink, whatsappLink } from '../../src/shared/phone';
import { formatItemNo, normalizeItemNo, parseItemLines, parseListReference } from '../../src/shared/ikea-ref';
import { toCsv } from '../../src/server/lib/csv';

describe('money', () => {
  it('converts decimal shekels to integer agorot without float drift', () => {
    expect(shekelsToAgorot(42.37)).toBe(4237);
    expect(shekelsToAgorot(0.1 + 0.2)).toBe(30);
    expect(shekelsToAgorot(1235)).toBe(123500);
    expect(() => shekelsToAgorot(Number.NaN)).toThrow();
  });
  it('formats ILS amounts', () => {
    expect(formatILS(285500)).toBe('₪2,855');
    expect(formatILS(1990)).toBe('₪19.90');
    expect(formatILS(-5000)).toBe('−₪50');
    expect(formatILS(0)).toBe('₪0');
  });
  it('parses operator input', () => {
    expect(parseShekelInput('300')).toBe(30000);
    expect(parseShekelInput(' ₪1,250.5 ')).toBe(125050);
    expect(parseShekelInput('')).toBeNull();
    expect(() => parseShekelInput('12a')).toThrow();
    expect(() => parseShekelInput('1.234')).toThrow();
  });
});

describe('pricing (rules verified against TIGO Stable)', () => {
  it('charges ₪10 per list line above 10 lines', () => {
    // Pairs observed in TIGO Stable: (lines, extra pay ₪)
    const observed: [number, number][] = [[0, 0], [1, 0], [10, 0], [13, 30], [14, 40], [16, 60], [18, 80], [19, 90], [21, 110], [25, 150], [35, 250]];
    for (const [lines, fee] of observed) expect(computeExtraFee(lines, DEFAULT_PRICING)).toBe(fee * 100);
  });
  it('computes totals from lines, fee and manual override', () => {
    const lines = [
      { qty: 4, unitPrice: 24500, packagesPerUnit: 1 },
      { qty: 1, unitPrice: 123500, packagesPerUnit: 5 },
      { qty: 2, unitPrice: null, packagesPerUnit: 1 },
    ];
    const t = computeTotals({ lines, serviceFee: 30000, manualTotal: null, rules: DEFAULT_PRICING });
    expect(t).toMatchObject({ ikeaTotal: 221500, packages: 11, itemLines: 3, extraFee: 0, calculatedTotal: 251500, total: 251500, adjustment: 0, unpricedLines: 1 });
    expect(t.final).toBe(false); // a line without price: the total is not final
    const m = computeTotals({ lines, serviceFee: 30000, manualTotal: 250000, rules: DEFAULT_PRICING });
    expect(m.total).toBe(250000);
    expect(m.final).toBe(true); // the operator decided
    expect(m.adjustment).toBe(0); // no "discount" against an incomplete calculation
    const priced = lines.slice(0, 2);
    const p = computeTotals({ lines: priced, serviceFee: 30000, manualTotal: 250000, rules: DEFAULT_PRICING });
    expect(p.adjustment).toBe(250000 - (221500 + 30000));
    // A zero manual total is treated as "not set" (same as Stable's manualTotal > 0 rule)
    expect(computeTotals({ lines, serviceFee: 30000, manualTotal: 0, rules: DEFAULT_PRICING }).manualTotal).toBeNull();
  });
  it('suggests a round-up cash amount', () => {
    expect(roundUpSuggestion(285500, 5000)).toBe(290000);
    expect(roundUpSuggestion(290000, 5000)).toBe(290000);
    expect(roundUpSuggestion(123, 0)).toBe(123);
  });
});

describe('status lifecycle', () => {
  it('allows the forward path and undo steps only', () => {
    expect(canTransition('NEW', 'CONFIRMED')).toBe(true);
    expect(canTransition('CONFIRMED', 'PURCHASED')).toBe(true);
    expect(canTransition('PURCHASED', 'DELIVERED')).toBe(true);
    expect(canTransition('NEW', 'DELIVERED')).toBe(false);
    expect(canTransition('DELIVERED', 'NEW')).toBe(false);
    expect(canTransition('CANCELLED', 'NEW')).toBe(true);
  });
  it('requires a reason to cancel or reopen a closed order', () => {
    expect(transitionNeedsReason('NEW', 'CANCELLED')).toBe(true);
    expect(transitionNeedsReason('DELIVERED', 'PURCHASED')).toBe(true);
    expect(transitionNeedsReason('NEW', 'CONFIRMED')).toBe(false);
  });
  it('defines queues like TIGO Stable', () => {
    expect(QUEUES.work).toEqual(['CONFIRMED', 'PURCHASED']);
    expect(QUEUES.new).toEqual(['NEW']);
    expect(QUEUES.active).not.toContain('DELIVERED');
    expect(QUEUES.active).not.toContain('CANCELLED');
  });
});

describe('phone normalization', () => {
  it.each([
    ['050-123-4567', '972501234567'],
    ['0501234567', '972501234567'],
    ['+972 50 123 4567', '972501234567'],
    ['00972501234567', '972501234567'],
    ['972501234567', '972501234567'],
    ['+972 050 123 4567', '972501234567'],
    ['52 123 4567', '972521234567'], // mobile without trunk zero (broken link in Stable)
    ['02-123-4567', '97221234567'],
    ['+1 (212) 555-0100', '12125550100'],
  ])('%s → %s', (input, expected) => {
    expect(normalizePhone(input)).toBe(expected);
  });
  it.each(['', 'No contact', '123', '0000', '+972 1', 'abc@example.com'])('rejects %j', (input) => {
    expect(normalizePhone(input)).toBeNull();
  });
  it('builds links', () => {
    expect(whatsappLink('972501234567', 'a b')).toBe('https://wa.me/972501234567?text=a%20b');
    expect(telLink('050-123-4567')).toBe('tel:+972501234567');
  });
});

describe('IKEA references', () => {
  it('normalizes article numbers', () => {
    expect(normalizeItemNo('202.074.10')).toBe('20207410');
    expect(normalizeItemNo('s595.527.87')).toBe('59552787');
    expect(normalizeItemNo('S59552787')).toBe('59552787');
    expect(normalizeItemNo('2020741')).toBeNull();
    expect(formatItemNo('20207410')).toBe('202.074.10');
  });
  it.each([
    ['https://www.ikea.com/il/he/favourites/lists/share/SYN0A1/', 'SYN0A1'],
    ['https://www.ikea.com/il/he/favourites/lists/share/syn0b2', 'SYN0B2'],
    ['www.ikea.com/il/en/favourites/lists/share/SYN0C3/?utm_source=whatsapp', 'SYN0C3'],
    ['  ABC123  ', 'ABC123'],
  ])('accepts %s', (input, code) => {
    const r = parseListReference(input);
    expect(r.ok && r.code).toBe(code);
    expect(r.ok && r.canonicalUrl).toBe(`https://www.ikea.com/il/he/favourites/lists/share/${code}/`);
  });
  it.each([
    ['', 'EMPTY'],
    ['https://www.ikea.com/us/en/favourites/lists/share/ABC123/', 'WRONG_MARKET'],
    ['https://www.ikea.com/il/he/favourites/lists/7c3c5f8e-1111-2222-3333-444455556666', 'PRIVATE_LIST'],
    ['https://evil.example.com/il/he/favourites/lists/share/ABC123/', 'NOT_IKEA'],
    ['https://www.ikea.com.evil.com/il/he/favourites/lists/share/ABC123/', 'NOT_IKEA'],
    ['https://www.ikea.com/il/he/p/billy-20522046/', 'UNRECOGNIZED'],
    ['hello world', 'UNRECOGNIZED'],
  ])('rejects %s as %s', (input, error) => {
    const r = parseListReference(input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe(error);
  });
  it('parses operator item lines and merges duplicates', () => {
    const r = parseItemLines('202.074.10 x4\n20207410 2\ns595.527.87\n4 x 002.145.05\nBILLY 205.220.46 ×2\n\n');
    expect(r.errors).toEqual([]);
    expect(r.lines).toEqual([
      { itemNo: '20207410', qty: 6 },
      { itemNo: '59552787', qty: 1 },
      { itemNo: '00214505', qty: 4 },
      { itemNo: '20522046', qty: 2 },
    ]);
    const bad = parseItemLines('hello\n202.074.10 x0');
    expect(bad.errors).toHaveLength(2);
  });
});

describe('CSV export', () => {
  it('escapes and neutralizes spreadsheet formulas', () => {
    const csv = toCsv(['a', 'b'], [['=HYPERLINK("x")', 'plain, "quoted"'], [1, null]]);
    expect(csv.startsWith('﻿')).toBe(true);
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv).toContain('"plain, ""quoted"""');
    expect(csv).toContain('1,\r\n');
  });
});
