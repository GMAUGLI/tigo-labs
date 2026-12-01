import { formatItemNo } from '../../shared/ikea-ref';
import { shekelsToAgorot, type Agorot } from '../../shared/money';
import type { ChildRef, LocationKind, StockStatus } from '../../shared/types';
import type { ListLine } from './client';
import type { ProductListData, SalesLocationEntry } from './schemas';

export interface ItemMeta {
  itemNo: string;
  itemType: 'ART' | 'SPR';
  name: string;
  description: string;
  imageUrl: string | null;
  packages: number;
  children: ChildRef[];
  regularPrice: Agorot | null;
  familyPrice: Agorot | null;
  /** Cash & carry stock in the selected store; null when IKEA gave no number. */
  stock: number | null;
  inRange: boolean | null;
  locations: SalesLocationEntry[];
  childLocations: Map<string, SalesLocationEntry[]>;
}

const BIDI = /[‎‏‪-‮⁦-⁩]/g;
const clean = (s: string | undefined) => (s ?? '').replace(BIDI, '').replace(/\s+/g, ' ').trim();

/** Indexes a (merged) item-meta-data response by item number for one store. */
export function indexProductData(data: ProductListData, storeId: string): Map<string, ItemMeta> {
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
    out.set(c.itemKey.itemNo, {
      itemNo: c.itemKey.itemNo,
      itemType: c.itemKey.itemType === 'SPR' ? 'SPR' : 'ART',
      name,
      description,
      imageUrl: mainImage ? withImageSize(mainImage) : null,
      packages: c.numberOfPackages ?? 0,
      children: (c.childItems ?? []).map((ch) => ({ itemNo: ch.itemKey.itemNo, qty: ch.quantity })),
      regularPrice: null,
      familyPrice: null,
      stock: null,
      inRange: null,
      locations: [],
      childLocations: new Map(),
    });
  }
  for (const p of data.salesPrices) {
    const meta = out.get(p.itemKey.itemNo);
    if (!meta) continue;
    const regular = p.salesPrices.find((s) => s.type === 'RegularSalesUnitPrice');
    const family = p.salesPrices.find((s) => /family/i.test(s.type));
    const fallback = p.salesPrices.find((s) => !/family/i.test(s.type));
    const chosen = regular ?? fallback;
    meta.regularPrice = chosen ? shekelsToAgorot(chosen.priceInclTax) : null;
    meta.familyPrice = family ? shekelsToAgorot(family.priceInclTax) : null;
  }
  for (const a of data.availabilities) {
    if (a.classUnitKey.classUnitType !== 'STO' || a.classUnitKey.classUnitCode !== storeId) continue;
    const meta = out.get(a.itemKey.itemNo);
    if (!meta) continue;
    const cc = a.buyingOption?.cashCarry;
    const qty = cc?.availability?.quantity;
    meta.stock = typeof qty === 'number' && Number.isFinite(qty) ? Math.max(0, Math.floor(qty)) : null;
    meta.inRange = cc?.range?.inRange ?? null;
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

/** Child article numbers that are referenced by combinations but missing from the index. */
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
  const best = [...entries].sort((a, b) => (a.recommendationRank ?? 99) - (b.recommendationRank ?? 99))[0];
  if (!best) return { kind: 'NONE', label: '—', aisle: null, bin: null };
  if (best.aisleAndBin) {
    const { aisle, bin } = best.aisleAndBin;
    return { kind: 'AISLE', label: `${aisle}/${bin}`, aisle, bin };
  }
  const division = best.division ? (DIVISION_LABELS[best.division] ?? humanize(best.division)) : 'store';
  if (best.type === 'CONTACT_STAFF' && best.division !== 'MARKET_HALL') {
    return { kind: 'STAFF', label: `Ask staff · ${division.toLowerCase()}`, aisle: null, bin: null };
  }
  return { kind: 'DEPARTMENT', label: division, aisle: null, bin: null };
}

export function stockStatus(meta: ItemMeta | undefined, required: number): StockStatus {
  if (!meta) return 'UNKNOWN';
  if (meta.inRange === false) return 'OUT';
  if (meta.stock === null) return 'UNKNOWN';
  if (meta.stock <= 0) return 'OUT';
  if (meta.stock < required) return 'LOW';
  return 'OK';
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
  packagesPerUnit: number;
  children: ChildRef[];
  found: boolean;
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
}

/**
 * Turns list lines + IKEA metadata into order items (what the client ordered)
 * and an aggregated pick list (what has to be collected in the store).
 * Combinations (SPR) are expanded into their articles; the same article coming
 * from several lines is collected once with the summed quantity.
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
        packagesPerUnit: 0,
        children: [],
        found: false,
      } satisfies BuiltItem;
    }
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
    } satisfies BuiltItem;
  });

  const required = new Map<string, { qty: number; parents: Set<string>; parentLocations?: SalesLocationEntry[] }>();
  const add = (itemNo: string, qty: number, parent?: string, parentLocations?: SalesLocationEntry[]) => {
    const entry = required.get(itemNo) ?? { qty: 0, parents: new Set<string>() };
    entry.qty += qty;
    if (parent) entry.parents.add(parent);
    if (parentLocations && !entry.parentLocations) entry.parentLocations = parentLocations;
    required.set(itemNo, entry);
  };
  for (const item of items) {
    const m = meta.get(item.itemNo);
    if (m && m.children.length > 0) {
      for (const ch of m.children) add(ch.itemNo, item.qty * ch.qty, item.itemNo, m.childLocations.get(ch.itemNo));
    } else {
      add(item.itemNo, item.qty);
    }
  }

  const pickLines: BuiltPickLine[] = [...required].map(([itemNo, req]) => {
    const m = meta.get(itemNo);
    const locationEntries = m && m.locations.length > 0 ? m.locations : (req.parentLocations ?? []);
    const status = stockStatus(m, req.qty);
    return {
      itemNo,
      name: m?.name ?? formatItemNo(itemNo),
      description: m?.description ?? '',
      qtyRequired: req.qty,
      stock: m?.stock ?? null,
      stockStatus: status,
      location: resolveLocation(locationEntries),
      parents: [...req.parents],
    };
  });
  pickLines.sort(comparePickLines);
  return { items, pickLines };
}

/** Packages for one unit, using IKEA's own rule: combinations count their children's packages. */
export function packagesPerUnit(m: ItemMeta, meta: Map<string, ItemMeta>): number {
  if (m.children.length === 0) return m.packages;
  let sum = 0;
  for (const ch of m.children) {
    const child = meta.get(ch.itemNo);
    if (!child) return m.packages; // child data missing: fall back to IKEA's combination figure
    sum += child.packages * ch.qty;
  }
  return sum;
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
