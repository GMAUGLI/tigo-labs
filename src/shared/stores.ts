import type { StoreInfo } from './types';

/**
 * IKEA Israel stores (ids from https://www.ikea.com/il/he/meta-data/informera/stores-detailed.json,
 * checked 2026-12-01). Store ids are stable; the list is configuration, not live data.
 */
export const IL_STORES: readonly StoreInfo[] = [
  { id: '613', name: 'Eshtaol', nameHe: 'אשתאול' },
  { id: '206', name: 'Netanya', nameHe: 'נתניה' },
  { id: '217', name: 'Rishon LeZion', nameHe: 'ראשון לציון' },
  { id: '318', name: 'Kiryat Ata', nameHe: 'קריית אתא' },
  { id: '531', name: "Be'er Sheva", nameHe: 'באר שבע' },
];

export function storeName(id: string): string {
  return IL_STORES.find((s) => s.id === id)?.name ?? `Store ${id}`;
}

export function isKnownStore(id: string): boolean {
  return IL_STORES.some((s) => s.id === id);
}
