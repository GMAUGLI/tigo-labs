import type { Agorot } from './money';

/**
 * Pricing rules. Values reverse-engineered from TIGO Stable and verified against
 * every order it served: a flat service (delivery) fee, plus a per-line fee for
 * each list line beyond the free allowance.
 */
export interface PricingRules {
  serviceFeeDefault: Agorot;
  freeItemLines: number;
  extraItemFee: Agorot;
  /** Step used to suggest a rounded-up cash amount in the client message. */
  roundingStep: Agorot;
}

export const DEFAULT_PRICING: PricingRules = {
  serviceFeeDefault: 30_000,
  freeItemLines: 10,
  extraItemFee: 1_000,
  roundingStep: 5_000,
};

export interface PricedLine {
  qty: number;
  /** null when IKEA did not return a price (item not sold in this market). */
  unitPrice: Agorot | null;
  packagesPerUnit: number;
}

export interface Totals {
  ikeaTotal: Agorot;
  itemLines: number;
  packages: number;
  serviceFee: Agorot;
  extraFee: Agorot;
  calculatedTotal: Agorot;
  manualTotal: Agorot | null;
  total: Agorot;
  /** total − calculatedTotal; non-zero only when a manual total is set. */
  adjustment: Agorot;
  unpricedLines: number;
}

export function computeExtraFee(itemLines: number, rules: Pick<PricingRules, 'freeItemLines' | 'extraItemFee'>): Agorot {
  return Math.max(0, itemLines - rules.freeItemLines) * rules.extraItemFee;
}

export function computeTotals(input: {
  lines: readonly PricedLine[];
  serviceFee: Agorot;
  manualTotal: Agorot | null;
  rules: PricingRules;
}): Totals {
  let ikeaTotal = 0;
  let packages = 0;
  let unpricedLines = 0;
  for (const line of input.lines) {
    if (line.unitPrice === null) unpricedLines += 1;
    else ikeaTotal += line.unitPrice * line.qty;
    packages += line.packagesPerUnit * line.qty;
  }
  const itemLines = input.lines.length;
  const extraFee = computeExtraFee(itemLines, input.rules);
  const calculatedTotal = ikeaTotal + input.serviceFee + extraFee;
  const manualTotal = input.manualTotal !== null && input.manualTotal > 0 ? input.manualTotal : null;
  const total = manualTotal ?? calculatedTotal;
  return {
    ikeaTotal,
    itemLines,
    packages,
    serviceFee: input.serviceFee,
    extraFee,
    calculatedTotal,
    manualTotal,
    total,
    adjustment: total - calculatedTotal,
    unpricedLines,
  };
}

/** Smallest multiple of `step` that is >= total. */
export function roundUpSuggestion(total: Agorot, step: Agorot): Agorot {
  if (step <= 0) return total;
  return Math.ceil(total / step) * step;
}
