import { formatItemNo } from '../../shared/ikea-ref';
import { shekelsToAgorot, type Agorot } from '../../shared/money';
import type { ChildRef, LocationKind, Logistics, StockStatus } from '../../shared/types';
import { IkeaError, type ListLine } from './client';
import type { ProductListData, SalesLocationEntry } from './schemas';

export interface ItemMeta {
  itemNo: string;
  itemType: 'ART' | 'SPR';
  name: string;
  description: string;
  imageUrl: string | null;
  /** IKEA numberOfPackages; null when missing or not a positive integer. */
  packages: number | null;
  children: ChildRef[];
  /** Regular retail price; null when missing or when IKEA returned conflicting prices. */
  regularPrice: Agorot | null;
  familyPrice: Agorot | null;
  /** Cash & carry stock in the selected store; null when IKEA gave no number. */
  stock: number | null;
  inRange: boolean | null;
  cashCarryAvailable: boolean | null;
  locations: SalesLocationEntry[];
  childLocations: Map<string, SalesLocationEntry[]>;
  /** Gross weight of one unit (all packages), grams; null unless every package has a weight. */
  unitWeightG: number | null;
  /** Longest known side over all packages, millimetres. */
  maxSideMm: number | null;
}

const BIDI = /[‎‏‪-‮⁦-⁩]/g;
const clean = (s: string | undefined) => (s ?? '').replace(BIDI, '').replace(/\s+/g, ' ').trim();
const MAX_NESTING = 12; // same limit as Stable's Apps Script

/** Indexes a (merged) item-meta-data response by item number for one store. */
export function indexProductData(
  data: ProductListData,
  storeId: string,
  opts: { retailUnit?: string; currency?: string } = {},
): Map<string, ItemMeta> {
  const retailUnit = (opts.retailUnit ?? 'IL').toUpperCase();
  const currency = opts.currency ?? 'ILS';
  const out = new Map<string, ItemMeta>();
  for (const c of data.communications) {
    const lc = c.localisedCommunications[0];
    const name = clean(lc?.productName) || clean(c.productNameGlobal) || formatItemNo(c.itemKey.itemNo);
    const description = [
      clean(lc?.productType?.name),
      clean(lc?.validDesign?.text),
      clean(lc?.measurements?.referenceMeasurements?.[0]?.metric),
    ]
      .filter(Boolean)
      .join(', ');
    const mainImage =
      lc?.media?.find((m) => m.typeName === 'MAIN_PRODUCT_IMAGE')?.variants?.[0]?.href ??
      lc?.media?.[0]?.variants?.[0]?.href ??
      null;
    const packages = Number.isInteger(c.numberOfPackages) && (c.numberOfPackages ?? 0) > 0 ? c.numberOfPackages! : null;
    const logistics = packageLogistics(lc?.packageMeasurements ?? [], packages);
    out.set(c.itemKey.itemNo, {
      itemNo: c.itemKey.itemNo,
      itemType: c.itemKey.itemType === 'SPR' ? 'SPR' : 'ART',
      name,
      description,
      imageUrl: mainImage ? withImageSize(mainImage) : null,
      packages,
      children: (c.childItems ?? []).map((ch) => ({ itemNo: ch.itemKey.itemNo, qty: ch.quantity })),
      regularPrice: null,
      familyPrice: null,
      stock: null,
      inRange: null,
      cashCarryAvailable: null,
      locations: [],
      childLocations: new Map(),
      ...logistics,
    });
  }

  // Prices: retail-unit level, regular price in the market currency. Several different
  // regular prices for one item are treated as unknown rather than guessed.
  const regular = new Map<string, Set<number>>();
  const family = new Map<string, number>();
  for (const p of data.salesPrices) {
    if (!out.has(p.itemKey.itemNo)) continue;
    if (p.classUnitKey && !(p.classUnitKey.classUnitType === 'RU' && p.classUnitKey.classUnitCode.toUpperCase() === retailUnit)) continue;
    for (const s of p.salesPrices) {
      if (s.currencyCode && s.currencyCode !== currency) continue;
      if (!Number.isFinite(s.priceInclTax) || s.priceInclTax < 0) continue;
      if (s.type === 'RegularSalesUnitPrice') {
        const set = regular.get(p.itemKey.itemNo) ?? new Set<number>();
        set.add(shekelsToAgorot(s.priceInclTax));
        regular.set(p.itemKey.itemNo, set);
      } else if (/family/i.test(s.type)) {
        family.set(p.itemKey.itemNo, shekelsToAgorot(s.priceInclTax));
      }
    }
  }
  for (const [itemNo, prices] of regular) out.get(itemNo)!.regularPrice = prices.size === 1 ? [...prices][0]! : null;
  for (const [itemNo, price] of family) out.get(itemNo)!.familyPrice = price;

  for (const a of data.availabilities) {
    if (a.classUnitKey.classUnitType !== 'STO' || a.classUnitKey.classUnitCode !== storeId) continue;
    const meta = out.get(a.itemKey.itemNo);
    if (!meta) continue;
    const cc = a.buyingOption?.cashCarry;
    const qty = cc?.availability?.quantity;
    meta.stock = typeof qty === 'number' && Number.isFinite(qty) ? Math.max(0, Math.floor(qty)) : null;
    meta.inRange = cc?.range?.inRange ?? null;
    meta.cashCarryAvailable = typeof a.availableForCashCarry === 'boolean' ? a.availableForCashCarry : null;
  }
  for (const l of data.salesLocations) {
    if (l.classUnitKey.classUnitCode !== storeId) continue;
    const meta = out.get(l.itemKey.itemNo);
    if (!meta) continue;
    meta.locations = l.salesLocations ?? [];
    for (const ch of l.childItems ?? []) meta.childLocations.set(ch.itemKey.itemNo, ch.salesLocations ?? []);
  }
  return out;
}

const SIDE_TYPES = new Set(['WIDTH', 'HEIGHT', 'LENGTH']);
const CM_UNITS = new Set(['ס"מ', 'cm']);
const KG_UNITS = new Set(['ק"ג', 'kg']);

/** Weight and longest side from IKEA packageMeasurements (metric units only, like Stable). */
export function packageLogistics(
  rows: readonly { type: string; valueMetric?: string | number; unitMetric?: string; packNo?: number | string }[],
  packages: number | null,
): { unitWeightG: number | null; maxSideMm: number | null } {
  const weights = new Map<string, number>();
  let maxSideMm: number | null = null;
  for (const r of rows) {
    const value = Number(String(r.valueMetric ?? '').replace(BIDI, '').trim());
    if (!Number.isFinite(value) || value < 0 || r.packNo === undefined) continue;
    const unit = clean(r.unitMetric);
    if (SIDE_TYPES.has(r.type) && CM_UNITS.has(unit)) {
      const mm = Math.round(value * 10);
      maxSideMm = maxSideMm === null ? mm : Math.max(maxSideMm, mm);
    } else if (r.type === 'WEIGHT' && KG_UNITS.has(unit)) {
      weights.set(String(r.packNo), Math.round(value * 1000));
    }
  }
  const unitWeightG = packages !== null && weights.size === packages ? [...weights.values()].reduce((a, b) => a + b, 0) : null;
  return { unitWeightG, maxSideMm };
}

/**
 * Child numbers referenced by combinations but not yet in the index. The caller
 * fetches them and asks again, so nested combinations resolve level by level.
 */
export function missingChildNumbers(meta: Map<string, ItemMeta>): string[] {
  const missing = new Set<string>();
  for (const m of meta.values()) for (const ch of m.children) if (!meta.has(ch.itemNo)) missing.add(ch.itemNo);
  return [...missing];
}

export interface ResolvedLocation {
  kind: LocationKind;
  label: string;
  aisle: string | null;
  bin: string | null;
}

const DIVISION_LABELS: Record<string, string> = {
  MARKET_HALL: 'Market hall',
  SHOWROOM: 'Showroom',
  WAREHOUSE: 'Warehouse',
  SELF_SERVE: 'Self-serve',
};

export function resolveLocation(entries: readonly SalesLocationEntry[]): ResolvedLocation {
  const sorted = [...entries].sort((a, b) => (a.recommendationRank ?? 99) - (b.recommendationRank ?? 99));
  // An aisle/bin anywhere in the list is the most useful answer (same preference as Stable).
  const aisle = sorted.find((e) => e.aisleAndBin);
  const best = aisle ?? sorted[0];
  if (!best) return { kind: 'NONE', label: '—', aisle: null, bin: null };
  if (best.aisleAndBin) {
    const { aisle: a, bin } = best.aisleAndBin;
    return { kind: 'AISLE', label: `${a}/${bin}`, aisle: a, bin };
  }
  const division = best.division ? (DIVISION_LABELS[best.division] ?? humanize(best.division)) : 'store';
  if (best.type === 'CONTACT_STAFF' && best.division !== 'MARKET_HALL') {
    return { kind: 'STAFF', label: `Ask staff · ${division.toLowerCase()}`, aisle: null, bin: null };
  }
  return { kind: 'DEPARTMENT', label: division, aisle: null, bin: null };
}

export function stockStatus(meta: ItemMeta | undefined, required: number): StockStatus {
  if (!meta) return 'UNKNOWN';
  if (meta.inRange === false || meta.cashCarryAvailable === false) return 'OUT';
  if (meta.stock === null) return 'UNKNOWN';
  if (meta.stock <= 0) return 'OUT';
  if (meta.stock < required) return 'LOW';
  return 'OK';
}

/** Availability of a combination as a whole; only real problems are reported. */
export function setStockStatus(meta: ItemMeta | undefined, qty: number): 'LOW' | 'OUT' | null {
  if (!meta || meta.itemType !== 'SPR') return null;
  const s = stockStatus(meta, qty);
  return s === 'LOW' || s === 'OUT' ? s : null;
}

export interface BuiltItem {
  position: number;
  itemNo: string;
  itemType: 'ART' | 'SPR' | 'UNKNOWN';
  name: string;
  description: string;
  imageUrl: string | null;
  qty: number;
  unitPrice: Agorot | null;
  familyPrice: Agorot | null;
  packagesPerUnit: number | null;
  children: ChildRef[];
  found: boolean;
  setStockStatus: 'LOW' | 'OUT' | null;
  setStock: number | null;
}

export interface BuiltPickLine {
  itemNo: string;
  name: string;
  description: string;
  qtyRequired: number;
  stock: number | null;
  stockStatus: StockStatus;
  location: ResolvedLocation;
  parents: string[];
  unitWeightG: number | null;
  maxSideMm: number | null;
}

/**
 * Turns list lines + IKEA metadata into order items (what the client ordered)
 * and an aggregated pick list (what has to be collected in the store).
 * Combinations (SPR) are expanded recursively into their articles, with cycle and
 * depth protection; every article is checked against its TOTAL demand across all
 * lines and combinations (as in Stable's Apps Script v3).
 */
export function buildOrderContent(lines: readonly ListLine[], meta: Map<string, ItemMeta>) {
  const items: BuiltItem[] = lines.map((line, position) => {
    const m = meta.get(line.itemNo);
    if (!m) {
      return {
        position,
        itemNo: line.itemNo,
        itemType: 'UNKNOWN',
        name: formatItemNo(line.itemNo),
        description: 'Not found in the IKEA Israel catalog',
        imageUrl: null,
        qty: line.qty,
        unitPrice: null,
        familyPrice: null,
        packagesPerUnit: null,
        children: [],
        found: false,
        setStockStatus: null,
        setStock: null,
      } satisfies BuiltItem;
    }
    const setStatus = setStockStatus(m, line.qty);
    return {
      position,
      itemNo: m.itemNo,
      itemType: m.itemType,
      name: m.name,
      description: m.description,
      imageUrl: m.imageUrl,
      qty: line.qty,
      unitPrice: m.regularPrice,
      familyPrice: m.familyPrice,
      packagesPerUnit: packagesPerUnit(m, meta),
      children: m.children,
      found: true,
      setStockStatus: setStatus,
      setStock: setStatus ? m.stock : null,
    } satisfies BuiltItem;
  });

  const required = new Map<string, { qty: number; parents: Set<string>; parentLocations?: SalesLocationEntry[] }>();
  const add = (itemNo: string, qty: number, parent: string | null, parentLocations?: SalesLocationEntry[]) => {
    const entry = required.get(itemNo) ?? { qty: 0, parents: new Set<string>() };
    entry.qty += qty;
    if (parent) entry.parents.add(parent);
    if (parentLocations && !entry.parentLocations) entry.parentLocations = parentLocations;
    required.set(itemNo, entry);
  };
  const expand = (itemNo: string, qty: number, topLine: string | null, path: string[], locs?: SalesLocationEntry[]) => {
    if (path.includes(itemNo)) {
      throw new IkeaError('UPSTREAM_CONTRACT', `Cyclic IKEA combination: ${[...path, itemNo].map(formatItemNo).join(' → ')}`);
    }
    if (path.length > MAX_NESTING) throw new IkeaError('UPSTREAM_CONTRACT', `IKEA combination nesting exceeds ${MAX_NESTING} levels`);
    const m = meta.get(itemNo);
    if (m?.itemType === 'SPR') {
      if (m.children.length === 0) throw new IkeaError('UPSTREAM_CONTRACT', `IKEA combination ${formatItemNo(itemNo)} has no components`);
      for (const ch of m.children) {
        expand(ch.itemNo, qty * ch.qty, topLine ?? itemNo, [...path, itemNo], m.childLocations.get(ch.itemNo));
      }
      return;
    }
    add(itemNo, qty, topLine, locs);
  };
  for (const item of items) expand(item.itemNo, item.qty, null, []);

  const pickLines: BuiltPickLine[] = [...required].map(([itemNo, req]) => {
    const m = meta.get(itemNo);
    const locationEntries = m && m.locations.length > 0 ? m.locations : (req.parentLocations ?? []);
    return {
      itemNo,
      name: m?.name ?? formatItemNo(itemNo),
      description: m?.description ?? '',
      qtyRequired: req.qty,
      stock: m?.stock ?? null,
      stockStatus: stockStatus(m, req.qty),
      location: resolveLocation(locationEntries),
      parents: [...req.parents],
      unitWeightG: m?.unitWeightG ?? null,
      maxSideMm: m?.maxSideMm ?? null,
    };
  });
  pickLines.sort(comparePickLines);
  return { items, pickLines };
}

/**
 * Packages for one unit, IKEA's own rule: combinations count the packages of
 * their articles (recursively). Unknown stays unknown (null), never 0; for a
 * combination with missing component data IKEA's own figure for the set is used.
 */
export function packagesPerUnit(m: ItemMeta, meta: Map<string, ItemMeta>, depth = 0): number | null {
  if (m.itemType !== 'SPR' || m.children.length === 0) return m.packages;
  if (depth > MAX_NESTING) return m.packages;
  let sum = 0;
  for (const ch of m.children) {
    const child = meta.get(ch.itemNo);
    const childPackages = child ? packagesPerUnit(child, meta, depth + 1) : null;
    if (childPackages === null) return m.packages;
    sum += childPackages * ch.qty;
  }
  return sum;
}

/** Order-level logistics from pick lines (articles only, like Stable). */
export function computeLogistics(
  lines: readonly { itemNo: string; name: string; qtyRequired: number; unitWeightG: number | null; maxSideMm: number | null }[],
  maxPackageSideCm: number,
): Logistics {
  let weightG = 0;
  let weightKnown = lines.length > 0;
  let largest: Logistics['largest'] = null;
  const oversized: Logistics['oversized'] = [];
  for (const l of lines) {
    if (l.unitWeightG === null) weightKnown = false;
    else weightG += l.unitWeightG * l.qtyRequired;
    if (l.maxSideMm !== null) {
      const cm = l.maxSideMm / 10;
      if (!largest || cm > largest.maxSideCm) largest = { itemNo: l.itemNo, name: l.name, maxSideCm: cm };
      if (cm > maxPackageSideCm) oversized.push({ itemNo: l.itemNo, name: l.name, maxSideCm: cm });
    }
  }
  return { totalWeightKg: weightKnown ? Math.round(weightG / 100) / 10 : null, largest, oversized, maxPackageSideCm };
}

// Order of the walk through an IKEA store (kept from TIGO Stable): showroom / market hall,
// then the self-serve warehouse aisles, then items collected via staff, then unknown.
const KIND_RANK: Record<LocationKind, number> = { DEPARTMENT: 0, AISLE: 1, STAFF: 2, NONE: 3 };

export function comparePickLines(
  a: { location: Pick<ResolvedLocation, 'kind' | 'aisle' | 'bin'>; name: string },
  b: { location: Pick<ResolvedLocation, 'kind' | 'aisle' | 'bin'>; name: string },
): number {
  const k = KIND_RANK[a.location.kind] - KIND_RANK[b.location.kind];
  if (k !== 0) return k;
  if (a.location.kind === 'AISLE') {
    const aisle = Number(a.location.aisle) - Number(b.location.aisle);
    if (aisle !== 0 && Number.isFinite(aisle)) return aisle;
    const bin = (a.location.bin ?? '').localeCompare(b.location.bin ?? '');
    if (bin !== 0) return bin;
  }
  return a.name.localeCompare(b.name);
}

function humanize(s: string): string {
  const lower = s.replace(/_/g, ' ').toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

function withImageSize(href: string): string {
  try {
    const url = new URL(href);
    url.searchParams.set('f', 's');
    return url.toString();
  } catch {
    return href;
  }
}
