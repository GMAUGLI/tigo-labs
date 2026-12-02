import type { PoolClient } from 'pg';
import type { Queryable } from '../../db/pool';
import type { BuiltItem, BuiltPickLine } from '../../ikea/mapper';
import { comparePickLines } from '../../ikea/mapper';
import { computeLogistics } from '../../ikea/mapper';
import { getSettings } from '../settings';
import {
  computeTotals,
  effectiveStairFee,
  standardStairFee,
  withPricingDefaults,
  type ApartmentFloor,
  type ElevatorAnswer,
  type PricingRules,
} from '../../../shared/pricing';
import { TERMINAL_STATUSES } from '../../../shared/status';
import { QUEUES, type OrderStatus, type QueueId } from '../../../shared/status';
import type {
  ImportStatus,
  ShoppingDateFlag,
  LocationKind,
  OrderDetail,
  OrderEventDto,
  OrderItemDto,
  OrderSource,
  OrderSummary,
  PickLineDto,
  StockStatus,
} from '../../../shared/types';

export interface OrderRow {
  id: string;
  number: number;
  status: OrderStatus;
  source: OrderSource;
  client_name: string;
  phone: string | null;
  phone_normalized: string | null;
  email: string | null;
  address: string;
  customer_notes: string | null;
  internal_notes: string | null;
  customer_list_url: string | null;
  customer_list_code: string | null;
  working_list_url: string | null;
  store_id: string;
  delivery_date: string | null;
  requested_date: string | null;
  apartment_floor: ApartmentFloor | null;
  elevator: ElevatorAnswer | null;
  stair_fee_override: number | null;
  stair_fee: number | null;
  shopping_date_flag: ShoppingDateFlag | null;
  total_final: boolean;
  service_fee: number;
  manual_total: number | null;
  pricing_rules: PricingRules;
  ikea_total: number;
  item_lines: number;
  packages: number;
  extra_fee: number;
  stock_issue_count: number;
  import_status: ImportStatus;
  import_error: string | null;
  imported_at: Date | null;
  availability_checked_at: Date | null;
  idempotency_key: string | null;
  version: number;
  created_at: Date;
  updated_at: Date;
}

export interface NewOrder {
  status?: OrderStatus;
  source: OrderSource;
  clientName: string;
  phone: string | null;
  phoneNormalized: string | null;
  email: string | null;
  address: string;
  customerNotes: string | null;
  internalNotes: string | null;
  customerListUrl: string | null;
  customerListCode: string | null;
  storeId: string;
  deliveryDate: string | null;
  requestedDate?: string | null;
  apartmentFloor?: ApartmentFloor | null;
  elevator?: ElevatorAnswer | null;
  serviceFee: number;
  pricingRules: PricingRules;
  idempotencyKey: string | null;
}

export async function insertOrder(db: Queryable, o: NewOrder): Promise<{ id: string; number: number }> {
  const { rows } = await db.query<{ id: string; number: number }>(
    `INSERT INTO customer_order
       (status, source, client_name, phone, phone_normalized, email, address, customer_notes, internal_notes,
        customer_list_url, customer_list_code, store_id, delivery_date, service_fee, pricing_rules, idempotency_key, requested_date,
        apartment_floor, elevator)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
     RETURNING id, number`,
    [
      o.status ?? 'NEW',
      o.source,
      o.clientName,
      o.phone,
      o.phoneNormalized,
      o.email,
      o.address,
      o.customerNotes,
      o.internalNotes,
      o.customerListUrl,
      o.customerListCode,
      o.storeId,
      o.deliveryDate,
      o.serviceFee,
      JSON.stringify(o.pricingRules),
      o.idempotencyKey,
      o.requestedDate ?? null,
      o.apartmentFloor ?? null,
      o.elevator ?? null,
    ],
  );
  return rows[0]!;
}

export async function getOrderRow(db: Queryable, id: string, forUpdate = false): Promise<OrderRow | null> {
  if (!isUuid(id)) return null;
  const { rows } = await db.query<OrderRow>(`SELECT * FROM customer_order WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`, [id]);
  return rows[0] ?? null;
}

export async function findByIdempotencyKey(db: Queryable, key: string): Promise<{ id: string; number: number } | null> {
  const { rows } = await db.query<{ id: string; number: number }>(
    'SELECT id, number FROM customer_order WHERE idempotency_key = $1',
    [key],
  );
  return rows[0] ?? null;
}

export async function addEvent(
  db: Queryable,
  orderId: string,
  actorId: string | null,
  type: string,
  data: Record<string, unknown> = {},
): Promise<void> {
  await db.query('INSERT INTO order_event (order_id, actor_id, type, data) VALUES ($1, $2, $3, $4)', [
    orderId,
    actorId,
    type,
    JSON.stringify(data),
  ]);
}

/** Replaces items and pick list of an order (after an import or item edit). */
export async function replaceContent(
  tx: PoolClient,
  orderId: string,
  items: readonly BuiltItem[],
  pickLines: readonly BuiltPickLine[],
  checkedAt: Date,
): Promise<void> {
  // Keep "picked" ticks for articles that are still in the list.
  const { rows: picked } = await tx.query<{ item_no: string }>(
    'SELECT item_no FROM order_pick_line WHERE order_id = $1 AND picked',
    [orderId],
  );
  const pickedSet = new Set(picked.map((r) => r.item_no));
  await tx.query('DELETE FROM order_item WHERE order_id = $1', [orderId]);
  await tx.query('DELETE FROM order_pick_line WHERE order_id = $1', [orderId]);
  for (const it of items) {
    await tx.query(
      `INSERT INTO order_item (order_id, position, item_no, item_type, name, description, image_url, qty, unit_price,
                               family_price, packages_per_unit, children, found, set_stock, set_stock_status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [
        orderId,
        it.position,
        it.itemNo,
        it.itemType,
        it.name,
        it.description,
        it.imageUrl,
        it.qty,
        it.unitPrice,
        it.familyPrice,
        it.packagesPerUnit,
        JSON.stringify(it.children),
        it.found,
        it.setStock,
        it.setStockStatus,
      ],
    );
  }
  for (const pl of pickLines) {
    await tx.query(
      `INSERT INTO order_pick_line (order_id, item_no, name, description, qty_required, stock, stock_status,
                                    location_kind, location_label, aisle, bin, parents, picked, checked_at,
                                    unit_weight_g, max_side_mm)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      [
        orderId,
        pl.itemNo,
        pl.name,
        pl.description,
        pl.qtyRequired,
        pl.stock,
        pl.stockStatus,
        pl.location.kind,
        pl.location.label,
        pl.location.aisle,
        pl.location.bin,
        pl.parents,
        pickedSet.has(pl.itemNo),
        checkedAt,
        pl.unitWeightG,
        pl.maxSideMm,
      ],
    );
  }
}

/** Recomputes stored totals from items, fee and the order's pricing snapshot. */
export async function refreshTotals(tx: Queryable, orderId: string): Promise<void> {
  const order = await getOrderRow(tx, orderId);
  if (!order) return;
  const { rows: items } = await tx.query<{ qty: number; unit_price: number | null; packages_per_unit: number | null }>(
    'SELECT qty, unit_price, packages_per_unit FROM order_item WHERE order_id = $1',
    [orderId],
  );
  const totals = orderTotals(order, items.map((i) => ({ qty: i.qty, unitPrice: i.unit_price, packagesPerUnit: i.packages_per_unit })));
  await tx.query(
    `UPDATE customer_order SET ikea_total = $2, item_lines = $3, packages = $4, extra_fee = $5, stair_fee = $6, total_final = $7,
            stock_issue_count = (SELECT count(*) FROM order_pick_line WHERE order_id = $1 AND stock_status <> 'OK')
                              + (SELECT count(*) FROM order_item WHERE order_id = $1 AND set_stock_status IS NOT NULL),
            updated_at = now()
      WHERE id = $1`,
    [orderId, totals.ikeaTotal, totals.itemLines, totals.packages, totals.extraFee, totals.stairFee, totals.final],
  );
}

/** Totals of an order: its own pricing snapshot, fees and effective stair fee. */
export function orderTotals(order: OrderRow, lines: { qty: number; unitPrice: number | null; packagesPerUnit: number | null }[]) {
  const rules = withPricingDefaults(order.pricing_rules);
  return computeTotals({
    lines,
    serviceFee: order.service_fee,
    manualTotal: order.manual_total,
    stairFee: effectiveStairFee({
      override: order.stair_fee_override,
      floor: order.apartment_floor,
      elevator: order.elevator,
      closed: TERMINAL_STATUSES.includes(order.status),
      rules,
    }),
    rules,
  });
}

const SUMMARY_COLUMNS = `
  id, number, status, source, client_name AS "clientName", phone, email, address, store_id AS "storeId",
  delivery_date AS "deliveryDate", requested_date AS "requestedDate", item_lines AS "itemLines", packages, extra_fee AS "extraFee",
  COALESCE(manual_total, ikea_total + service_fee + extra_fee + COALESCE(stair_fee, 0)) AS total,
  total_final AS "totalFinal", import_status AS "importStatus",
  stock_issue_count AS "stockIssueCount", created_at AS "createdAt", updated_at AS "updatedAt"`;

export interface ListQuery {
  queue: QueueId;
  q?: string;
  limit: number;
  offset: number;
}

function searchClause(q: string | undefined, params: unknown[]): string {
  const term = q?.trim();
  if (!term) return '';
  const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  params.push(like);
  const p = `$${params.length}`;
  const digits = term.replace(/\D/g, '');
  let numberClause = '';
  if (/^#?\d{1,9}$/.test(term)) {
    params.push(Number(digits));
    numberClause = ` OR number = $${params.length}`;
  }
  let phoneClause = '';
  if (digits.length >= 4) {
    params.push(`%${digits}%`);
    phoneClause = ` OR regexp_replace(coalesce(phone, ''), '\\D', '', 'g') LIKE $${params.length}`;
  }
  return ` AND (client_name ILIKE ${p} OR address ILIKE ${p} OR email ILIKE ${p} OR phone ILIKE ${p}${numberClause}${phoneClause})`;
}

export async function listOrders(db: Queryable, query: ListQuery): Promise<{ orders: OrderSummary[]; total: number }> {
  const params: unknown[] = [QUEUES[query.queue]];
  const where = `status = ANY($1::text[])${searchClause(query.q, params)}`;
  const order =
    query.queue === 'work' ? 'delivery_date ASC NULLS LAST, created_at DESC' : 'created_at DESC, number DESC';
  const countParams = [...params];
  params.push(query.limit, query.offset);
  const [list, count] = await Promise.all([
    db.query<OrderSummary & { createdAt: Date; updatedAt: Date }>(
      `SELECT ${SUMMARY_COLUMNS} FROM customer_order WHERE ${where} ORDER BY ${order} LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    ),
    db.query<{ n: number }>(`SELECT count(*)::int AS n FROM customer_order WHERE ${where}`, countParams),
  ]);
  return {
    orders: list.rows.map((r) => ({ ...r, createdAt: iso(r.createdAt)!, updatedAt: iso(r.updatedAt)! })),
    total: count.rows[0]?.n ?? 0,
  };
}

export async function queueCounts(db: Queryable): Promise<Record<QueueId, number>> {
  const { rows } = await db.query<{ status: OrderStatus; n: number }>(
    'SELECT status, count(*)::int AS n FROM customer_order GROUP BY status',
  );
  const byStatus = new Map(rows.map((r) => [r.status, r.n]));
  const counts = {} as Record<QueueId, number>;
  for (const [queue, statuses] of Object.entries(QUEUES) as [QueueId, readonly OrderStatus[]][]) {
    counts[queue] = statuses.reduce((sum, s) => sum + (byStatus.get(s) ?? 0), 0);
  }
  return counts;
}

export async function getOrderDetail(db: Queryable, id: string): Promise<OrderDetail | null> {
  const o = await getOrderRow(db, id);
  if (!o) return null;
  const [items, pick, events, dups, settings] = await Promise.all([
    db.query<{
      id: number;
      position: number;
      item_no: string;
      item_type: OrderItemDto['itemType'];
      name: string;
      description: string;
      image_url: string | null;
      qty: number;
      unit_price: number | null;
      family_price: number | null;
      packages_per_unit: number | null;
      children: OrderItemDto['children'];
      found: boolean;
      set_stock: number | null;
      set_stock_status: 'LOW' | 'OUT' | null;
    }>('SELECT * FROM order_item WHERE order_id = $1 ORDER BY position', [id]),
    db.query<{
      id: number;
      item_no: string;
      name: string;
      description: string;
      qty_required: number;
      stock: number | null;
      stock_status: StockStatus;
      location_kind: LocationKind;
      location_label: string;
      aisle: string | null;
      bin: string | null;
      parents: string[];
      picked: boolean;
      checked_at: Date;
      unit_weight_g: number | null;
      max_side_mm: number | null;
    }>('SELECT * FROM order_pick_line WHERE order_id = $1', [id]),
    db.query<{ id: number; at: Date; actor_name: string | null; type: string; data: Record<string, unknown> }>(
      `SELECT e.id, e.at, u.name AS actor_name, e.type, e.data
         FROM order_event e LEFT JOIN app_user u ON u.id = e.actor_id
        WHERE e.order_id = $1 ORDER BY e.at DESC, e.id DESC LIMIT 200`,
      [id],
    ),
    db.query<{ id: string; number: number; status: OrderStatus; created_at: Date }>(
      `SELECT id, number, status, created_at FROM customer_order
        WHERE id <> $1
          AND ((customer_list_code IS NOT NULL AND customer_list_code = $2)
               OR (phone_normalized IS NOT NULL AND phone_normalized = $3))
          AND created_at BETWEEN $4::timestamptz - interval '14 days' AND $4::timestamptz + interval '14 days'
        ORDER BY created_at DESC LIMIT 5`,
      [id, o.customer_list_code, o.phone_normalized, o.created_at],
    ),
    getSettings(db),
  ]);

  const itemDtos: OrderItemDto[] = items.rows.map((i) => ({
    id: i.id,
    position: i.position,
    itemNo: i.item_no,
    itemType: i.item_type,
    name: i.name,
    description: i.description,
    imageUrl: i.image_url,
    qty: i.qty,
    unitPrice: i.unit_price,
    familyPrice: i.family_price,
    packagesPerUnit: i.packages_per_unit,
    children: i.children,
    found: i.found,
    setStock: i.set_stock,
    setStockStatus: i.set_stock_status,
  }));
  const pickDtos: PickLineDto[] = pick.rows
    .map((p) => ({
      id: p.id,
      itemNo: p.item_no,
      name: p.name,
      description: p.description,
      qtyRequired: p.qty_required,
      stock: p.stock,
      stockStatus: p.stock_status,
      locationKind: p.location_kind,
      locationLabel: p.location_label,
      aisle: p.aisle,
      bin: p.bin,
      parents: p.parents,
      picked: p.picked,
      checkedAt: iso(p.checked_at)!,
      unitWeightG: p.unit_weight_g,
      maxSideMm: p.max_side_mm,
    }))
    .sort((a, b) =>
      comparePickLines(
        { name: a.name, location: { kind: a.locationKind, aisle: a.aisle, bin: a.bin } },
        { name: b.name, location: { kind: b.locationKind, aisle: b.aisle, bin: b.bin } },
      ),
    );
  const totals = orderTotals(
    o,
    itemDtos.map((i) => ({ qty: i.qty, unitPrice: i.unitPrice, packagesPerUnit: i.packagesPerUnit })),
  );
  const rules = withPricingDefaults(o.pricing_rules);
  const eventDtos: OrderEventDto[] = events.rows.map((e) => ({
    id: e.id,
    at: iso(e.at)!,
    actorName: e.actor_name,
    type: e.type,
    data: e.data,
  }));

  return {
    id: o.id,
    number: o.number,
    status: o.status,
    source: o.source,
    clientName: o.client_name,
    phone: o.phone,
    phoneNormalized: o.phone_normalized,
    email: o.email,
    address: o.address,
    storeId: o.store_id,
    deliveryDate: o.delivery_date,
    requestedDate: o.requested_date,
    itemLines: totals.itemLines,
    packages: totals.packages,
    extraFee: totals.extraFee,
    total: totals.total,
    totalFinal: totals.final,
    importStatus: o.import_status,
    stockIssueCount: pickDtos.filter((p) => p.stockStatus !== 'OK').length + itemDtos.filter((i) => i.setStockStatus).length,
    createdAt: iso(o.created_at)!,
    updatedAt: iso(o.updated_at)!,
    customerNotes: o.customer_notes,
    internalNotes: o.internal_notes,
    customerListUrl: o.customer_list_url,
    customerListCode: o.customer_list_code,
    workingListUrl: o.working_list_url,
    serviceFee: o.service_fee,
    manualTotal: o.manual_total,
    apartmentFloor: o.apartment_floor,
    elevator: o.elevator,
    stairFeeOverride: o.stair_fee_override,
    stairFeeStandard: standardStairFee(o.apartment_floor, o.elevator, rules),
    shoppingDateFlag: o.shopping_date_flag,
    pricingRules: rules,
    totals,
    logistics: computeLogistics(pickDtos, settings.maxPackageSideCm),
    importError: o.import_error,
    importedAt: iso(o.imported_at),
    availabilityCheckedAt: iso(o.availability_checked_at),
    version: o.version,
    items: itemDtos,
    pickLines: pickDtos,
    events: eventDtos,
    duplicates: dups.rows.map((d) => ({ id: d.id, number: d.number, status: d.status, createdAt: iso(d.created_at)! })),
  };
}

export function iso(d: Date | null | undefined): string | null {
  return d ? d.toISOString() : null;
}

export function isUuid(s: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
}
