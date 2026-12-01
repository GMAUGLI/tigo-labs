/**
 * Money is stored and computed as integer agorot (1 ILS = 100 agorot) to avoid
 * floating point drift. IKEA prices arrive as decimal shekels (e.g. 42.37).
 */
export type Agorot = number;

export function shekelsToAgorot(value: number): Agorot {
  if (!Number.isFinite(value)) throw new RangeError(`Invalid money amount: ${value}`);
  return Math.round(value * 100);
}

export function agorotToShekels(value: Agorot): number {
  return value / 100;
}

/** Parses operator input like "300", "300.5", "1,250" into agorot. Returns null for empty input. */
export function parseShekelInput(input: string): Agorot | null {
  const cleaned = input.replace(/[₪\s,]/g, '');
  if (cleaned === '') return null;
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) throw new RangeError('Enter an amount like 300 or 299.90');
  return shekelsToAgorot(Number(cleaned));
}

const whole = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const fractional = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** "₪2,855" for whole amounts, "₪19.90" otherwise, "−₪50" for negatives. */
export function formatILS(value: Agorot): string {
  const sign = value < 0 ? '−' : '';
  const abs = Math.abs(value);
  const body = abs % 100 === 0 ? whole.format(abs / 100) : fractional.format(abs / 100);
  return `${sign}₪${body}`;
}
