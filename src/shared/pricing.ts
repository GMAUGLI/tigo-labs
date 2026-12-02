import type { Agorot } from './money';

/**
 * Pricing rules, taken from TIGO Stable's Apps Script (Config.gs / Pricing.gs)
 * and verified against every order Stable served:
 *  - flat service (delivery) fee, default ₪300;
 *  - the first 10 unique list positions are included, every further one adds ₪10;
 *  - stair carrying without an elevator: ₪20 for the 1st floor + ₪50 per further floor;
 *  - cash suggestion rounded up to ₪50.
 */
export interface PricingRules {
  serviceFeeDefault: Agorot;
  freeItemLines: number;
  extraItemFee: Agorot;
  /** Step used to suggest a rounded-up cash amount in the client message. */
  roundingStep: Agorot;
  stairFeeFirstFloor: Agorot;
  stairFeePerExtraFloor: Agorot;
}

export const DEFAULT_PRICING: PricingRules = {
  serviceFeeDefault: 30_000,
  freeItemLines: 10,
  extraItemFee: 1_000,
  roundingStep: 5_000,
  stairFeeFirstFloor: 2_000,
  stairFeePerExtraFloor: 5_000,
};

/** Rules stored in an order before a rule existed get today's default for it. */
export function withPricingDefaults(rules: Partial<PricingRules> | null | undefined): PricingRules {
  return { ...DEFAULT_PRICING, ...(rules ?? {}) };
}

// ---------- stair carrying ----------

export const FLOOR_OPTIONS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10+', 'other'] as const;
export type ApartmentFloor = (typeof FLOOR_OPTIONS)[number];
export const ELEVATOR_OPTIONS = ['yes', 'no', 'unsure'] as const;
export type ElevatorAnswer = (typeof ELEVATOR_OPTIONS)[number];

/**
 * Standard stair fee from the client's answers, or null when it must be decided
 * by the operator ("10th floor or higher", "basement / other", unknown elevator).
 * Same rule as Stable's calculateStairFeeFromAnswers_.
 */
export function standardStairFee(
  floor: ApartmentFloor | null,
  elevator: ElevatorAnswer | null,
  rules: Pick<PricingRules, 'stairFeeFirstFloor' | 'stairFeePerExtraFloor'>,
): Agorot | null {
  if (elevator === 'yes') return 0;
  if (floor === '0') return 0;
  if (elevator !== 'no' || floor === null || floor === '10+' || floor === 'other') return null;
  const n = Number(floor);
  return rules.stairFeeFirstFloor + (n - 1) * rules.stairFeePerExtraFloor;
}

/**
 * The stair fee that applies to an order: the operator's override (0 included),
 * else the standard fee; closed orders never get a fee charged retroactively.
 */
export function effectiveStairFee(input: {
  override: Agorot | null;
  floor: ApartmentFloor | null;
  elevator: ElevatorAnswer | null;
  closed: boolean;
  rules: PricingRules;
}): Agorot | null {
  if (input.override !== null) return input.override;
  const standard = standardStairFee(input.floor, input.elevator, input.rules);
  if (standard !== null) return standard;
  return input.closed ? 0 : null;
}

// ---------- totals ----------

export interface PricedLine {
  qty: number;
  /** null when IKEA did not return a (single, unambiguous) price. */
  unitPrice: Agorot | null;
  /** null when the package count is unknown. */
  packagesPerUnit: number | null;
}

export interface Totals {
  ikeaTotal: Agorot;
  itemLines: number;
  packages: number;
  packagesComplete: boolean;
  serviceFee: Agorot;
  extraFee: Agorot;
  /** null = pending the operator's decision. */
  stairFee: Agorot | null;
  calculatedTotal: Agorot;
  manualTotal: Agorot | null;
  total: Agorot;
  /** All prices and fees known (or a manual total set): the total may be quoted to the client. */
  final: boolean;
  /** total − calculatedTotal; non-zero only when a manual total overrides a complete calculation. */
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
  stairFee?: Agorot | null;
  rules: PricingRules;
}): Totals {
  let ikeaTotal = 0;
  let packages = 0;
  let unpricedLines = 0;
  let packagesComplete = input.lines.length > 0;
  for (const line of input.lines) {
    if (line.unitPrice === null) unpricedLines += 1;
    else ikeaTotal += line.unitPrice * line.qty;
    if (line.packagesPerUnit === null || line.packagesPerUnit <= 0) packagesComplete = false;
    else packages += line.packagesPerUnit * line.qty;
  }
  const stairFee = input.stairFee === undefined ? 0 : input.stairFee;
  const itemLines = input.lines.length;
  const extraFee = computeExtraFee(itemLines, input.rules);
  const calculatedTotal = ikeaTotal + input.serviceFee + extraFee + (stairFee ?? 0);
  const complete = unpricedLines === 0 && stairFee !== null;
  const manualTotal = input.manualTotal !== null && input.manualTotal > 0 ? input.manualTotal : null;
  const total = manualTotal ?? calculatedTotal;
  return {
    ikeaTotal,
    itemLines,
    packages,
    packagesComplete,
    serviceFee: input.serviceFee,
    extraFee,
    stairFee,
    calculatedTotal,
    manualTotal,
    total,
    final: manualTotal !== null || complete,
    adjustment: manualTotal !== null && complete ? total - calculatedTotal : 0,
    unpricedLines,
  };
}

/** Smallest multiple of `step` that is >= total. */
export function roundUpSuggestion(total: Agorot, step: Agorot): Agorot {
  if (step <= 0) return total;
  return Math.ceil(total / step) * step;
}
