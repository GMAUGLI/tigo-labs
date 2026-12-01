import { formatItemNo } from './ikea-ref';
import { formatILS } from './money';
import { roundUpSuggestion, type Totals } from './pricing';
import type { PickLineDto } from './types';

export interface ClientMessageInput {
  number: number;
  totals: Totals;
  storeName: string;
  deliveryDate: string | null; // ISO date (YYYY-MM-DD)
  deliveryTimeText: string;
  availabilityCheckedAt: string | null; // ISO timestamp
  pickLines: Pick<PickLineDto, 'itemNo' | 'name' | 'qtyRequired' | 'stock' | 'stockStatus'>[];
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

/**
 * Builds the WhatsApp / e-mail text sent to the client.
 *
 * Differences from TIGO Stable (intentional fixes):
 *  - The breakdown always adds up: a manual total is shown as an explicit
 *    "Adjustment" line instead of silently hiding the extra-items fee.
 *  - Items with partial stock are reported separately from out-of-stock items,
 *    and every article is listed once (pick lines are already aggregated).
 *  - The delivery time is only promised together with a confirmed date.
 */
export function buildClientMessage(input: ClientMessageInput): string {
  const t = input.totals;
  const store = storeLabel(input.storeName);
  const lines: string[] = ['Thank you for your order!', '', `Order #${input.number}`, ''];

  lines.push(`IKEA items: ${formatILS(t.ikeaTotal)}`);
  lines.push(`Delivery: ${formatILS(t.serviceFee)}`);
  if (t.extraFee > 0) lines.push(`Extra items fee: ${formatILS(t.extraFee)}`);
  if (t.adjustment !== 0) lines.push(`${t.adjustment < 0 ? 'Discount' : 'Adjustment'}: ${formatILS(t.adjustment)}`);
  lines.push(`Total: ${formatILS(t.total)}`);

  if (input.deliveryDate) {
    lines.push('', `IKEA shopping date confirmed: ${formatDate(input.deliveryDate)}.`);
    if (input.deliveryTimeText.trim()) lines.push(`Delivery time: ${input.deliveryTimeText.trim()}`);
  }

  if (input.pickLines.length > 0) {
    if (input.availabilityCheckedAt) {
      lines.push('', `Availability checked: ${formatDateTime(input.availabilityCheckedAt, input.timeZone)}`);
    } else {
      lines.push('');
    }
    const out = input.pickLines.filter((l) => l.stockStatus === 'OUT');
    const low = input.pickLines.filter((l) => l.stockStatus === 'LOW');
    const unknown = input.pickLines.filter((l) => l.stockStatus === 'UNKNOWN');
    if (out.length === 0 && low.length === 0 && unknown.length === 0) {
      lines.push(`All items are currently available at ${store}.`);
    }
    if (out.length > 0) {
      lines.push(`Currently OUT OF STOCK at ${store}:`);
      for (const l of out) lines.push(`- ${l.name} — ${formatItemNo(l.itemNo)}`);
    }
    if (low.length > 0) {
      lines.push(`Not enough stock at ${store}:`);
      for (const l of low) lines.push(`- ${l.name} — ${formatItemNo(l.itemNo)} (need ${l.qtyRequired}, available ${l.stock ?? 0})`);
    }
    if (unknown.length > 0) {
      lines.push(`Availability could not be confirmed at ${store}:`);
      for (const l of unknown) lines.push(`- ${l.name} — ${formatItemNo(l.itemNo)}`);
    }
  }

  const finalList = input.workingListUrl?.trim();
  const customerList = input.customerListUrl?.trim();
  if (finalList) {
    lines.push('', 'Final IKEA shopping list:', finalList, '', 'This is the final list I will use at checkout.');
    lines.push('', `Payment: ${formatILS(t.total)} cash upon delivery.`, '', 'Please prepare the exact amount, as I do not carry change.');
    const rounded = roundUpSuggestion(t.total, input.roundingStep);
    if (rounded > t.total) {
      lines.push(
        `If exact payment is inconvenient, you’re welcome to round it up to ${formatILS(rounded)}.`,
        `Any extra is appreciated and helps me keep improving ${input.businessName} service. 🙂`,
      );
    }
  } else if (customerList) {
    lines.push('', 'Your submitted IKEA list:', customerList, '', 'No changes will be made without your approval.');
  }
  return lines.join('\n');
}
