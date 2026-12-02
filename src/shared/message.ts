import { formatItemNo } from './ikea-ref';
import { formatILS } from './money';
import { roundUpSuggestion, type ApartmentFloor, type Totals } from './pricing';
import type { ImportStatus, OrderItemDto, PickLineDto, ShoppingDateFlag } from './types';

export interface ClientMessageInput {
  number: number;
  totals: Totals;
  storeName: string;
  deliveryDate: string | null; // confirmed IKEA shopping date (YYYY-MM-DD)
  requestedDate?: string | null; // date the client asked for
  shoppingDateFlag?: ShoppingDateFlag | null;
  deliveryTimeText: string;
  availabilityCheckedAt: string | null; // ISO timestamp
  importStatus?: ImportStatus;
  pickLines: Pick<PickLineDto, 'itemNo' | 'name' | 'qtyRequired' | 'stock' | 'stockStatus'>[];
  items?: Pick<OrderItemDto, 'itemNo' | 'name' | 'qty' | 'setStock' | 'setStockStatus'>[];
  apartmentFloor?: ApartmentFloor | null;
  stairFeeStandard?: number | null;
  workingListUrl: string | null;
  customerListUrl: string | null;
  businessName: string;
  roundingStep: number;
  timeZone?: string;
}

export function formatDate(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  if (!y || !m || !d) return isoDate;
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(Date.UTC(y, m - 1, d)),
  );
}

export function formatDateTime(iso: string, timeZone = 'Asia/Jerusalem'): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone,
  }).format(date);
}

export function storeLabel(storeName: string): string {
  const name = storeName.trim();
  if (!name) return 'IKEA';
  return name.toLowerCase().startsWith('ikea') ? name : `IKEA ${name}`;
}

const PENDING = 'pending confirmation';

/** "Stair carrying (3 levels): ₪120" — the level count only when the standard rule produced the fee. */
export function stairLine(t: Totals, floor: ApartmentFloor | null | undefined, standard: number | null | undefined): string | null {
  if (t.stairFee === null) return `Stair carrying: ${PENDING}`;
  if (t.stairFee <= 0) return null;
  const n = floor && /^\d$/.test(floor) ? Number(floor) : NaN;
  const label = n > 0 && standard === t.stairFee ? `Stair carrying (${n} ${n === 1 ? 'level' : 'levels'})` : 'Stair carrying';
  return `${label}: ${formatILS(t.stairFee)}`;
}

function shoppingDateLines(input: ClientMessageInput): string[] {
  if (input.deliveryDate) {
    const lines = [`IKEA shopping date confirmed: ${formatDate(input.deliveryDate)}.`];
    if (input.deliveryTimeText.trim()) lines.push(`Delivery time: ${input.deliveryTimeText.trim()}`);
    return lines;
  }
  const requested = input.requestedDate ? formatDate(input.requestedDate) : null;
  if (input.shoppingDateFlag === 'NEEDS_RESCHEDULE') {
    return requested
      ? [`Preferred IKEA shopping date: ${requested}.`, 'This date needs to be rescheduled.']
      : ['The IKEA shopping date needs to be rescheduled.'];
  }
  if (requested) return [`Preferred IKEA shopping date: ${requested} — pending confirmation.`];
  if (input.shoppingDateFlag === 'FLEXIBLE') return ['IKEA shopping date: flexible.'];
  return [];
}

/**
 * Builds the WhatsApp / e-mail text sent to the client. It merges TIGO Stable's two
 * generators (Apps Script "Summary for client" and the Replit dashboard) and fixes:
 *  - a total with a missing price or an undecided stair fee is shown as "pending",
 *    never as a partial sum presented as final;
 *  - the breakdown always adds up (a manual total appears as Discount/Adjustment);
 *  - a requested date is never called "confirmed";
 *  - internal logistics notes (vehicle fit) are not sent to the client.
 */
export function buildClientMessage(input: ClientMessageInput): string {
  const t = input.totals;
  const store = storeLabel(input.storeName);
  const lines: string[] = ['Thank you for your order!', '', `Order #${input.number}`, ''];

  lines.push(`IKEA items: ${t.unpricedLines > 0 ? PENDING : formatILS(t.ikeaTotal)}`);
  lines.push(`Delivery: ${formatILS(t.serviceFee)}`);
  if (t.extraFee > 0) lines.push(`Extra items fee: ${formatILS(t.extraFee)}`);
  const stair = stairLine(t, input.apartmentFloor, input.stairFeeStandard);
  if (stair) lines.push(stair);
  if (t.adjustment !== 0) lines.push(`${t.adjustment < 0 ? 'Discount' : 'Adjustment'}: ${formatILS(t.adjustment)}`);
  lines.push(`Total: ${t.final ? formatILS(t.total) : 'pending'}`);

  const dates = shoppingDateLines(input);
  if (dates.length) lines.push('', ...dates);

  const finalList = input.workingListUrl?.trim();
  if (finalList) {
    lines.push(
      '',
      'Final IKEA shopping list:',
      finalList,
      '',
      'This final list reflects the items included in your order.',
      'Online availability may differ from items physically found in store.',
      '',
      t.final ? `Payment: ${formatILS(t.total)} cash upon delivery.` : 'Payment: cash upon delivery.',
      '',
      'Please prepare the exact amount, as I do not carry change.',
    );
    const rounded = roundUpSuggestion(t.total, input.roundingStep);
    if (t.final && rounded > t.total) {
      lines.push(
        `If exact payment is inconvenient, you’re welcome to round it up to ${formatILS(rounded)}.`,
        `Any extra is appreciated and helps me keep improving ${input.businessName} service. 🙂`,
      );
    }
    return lines.join('\n');
  }

  lines.push('');
  if (input.availabilityCheckedAt && input.pickLines.length > 0) {
    lines.push(`Availability checked: ${formatDateTime(input.availabilityCheckedAt, input.timeZone)}`);
  }
  const issues = availabilityLines(input, store);
  lines.push(...issues.lines);

  const customerList = input.customerListUrl?.trim();
  if (customerList) {
    lines.push('', 'Your submitted IKEA list:', customerList, '', 'No changes will be made without your approval.');
  } else if (issues.hasIssues) {
    lines.push('', 'No changes will be made without your approval.');
  }
  return lines.join('\n');
}

function availabilityLines(input: ClientMessageInput, store: string): { lines: string[]; hasIssues: boolean } {
  if (input.importStatus === 'failed') return { lines: ['I could not complete the automatic IKEA availability check.'], hasIssues: false };
  if (input.pickLines.length === 0) {
    return input.customerListUrl
      ? { lines: ['Availability has not been checked yet.'], hasIssues: false }
      : { lines: ['No valid IKEA list is currently attached to this order.'], hasIssues: false };
  }
  const label = (name: string, itemNo: string, set = false) => `${name} — ${set ? 's' : ''}${formatItemNo(itemNo)}`;
  const out = input.pickLines.filter((l) => l.stockStatus === 'OUT').map((l) => label(l.name, l.itemNo));
  const low = input.pickLines
    .filter((l) => l.stockStatus === 'LOW')
    .map((l) => `${label(l.name, l.itemNo)} — only ${l.stock ?? 0} available, requested ${l.qtyRequired}`);
  const unknown = input.pickLines
    .filter((l) => l.stockStatus === 'UNKNOWN')
    .map((l) => `${label(l.name, l.itemNo)} — availability unknown / check in store`);
  for (const s of input.items ?? []) {
    if (s.setStockStatus === 'OUT') out.push(`${label(s.name, s.itemNo, true)} (set)`);
    if (s.setStockStatus === 'LOW') low.push(`${label(s.name, s.itemNo, true)} (set) — only ${s.setStock ?? 0} available, requested ${s.qty}`);
  }
  if (out.length + low.length + unknown.length === 0) {
    return { lines: [`All items are currently available at ${store}.`], hasIssues: false };
  }
  const lines: string[] = [];
  if (out.length) lines.push(`Currently OUT OF STOCK at ${store}:`, ...out.map((x) => `- ${x}`));
  if (low.length) lines.push(...(lines.length ? [''] : []), `Limited stock at ${store}:`, ...low.map((x) => `- ${x}`));
  if (unknown.length) lines.push(...(lines.length ? [''] : []), `Some items need confirmation at ${store}:`, ...unknown.map((x) => `- ${x}`));
  return { lines, hasIssues: true };
}
