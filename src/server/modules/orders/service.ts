import { z } from 'zod';
import { withTx, type Db } from '../../db/pool';
import { IkeaError, type IkeaClient, type ListLine } from '../../ikea/client';
import { buildOrderContent, indexProductData, missingChildNumbers, resolveLocation, setStockStatus, stockStatus } from '../../ikea/mapper';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors';
import { getSettings } from '../settings';
import { addEvent, findByIdempotencyKey, getOrderRow, insertOrder, refreshTotals, replaceContent } from './repo';
import { parseListReference, parseItemLines } from '../../../shared/ikea-ref';
import { normalizePhone } from '../../../shared/phone';
import { canTransition, ORDER_STATUSES, transitionNeedsReason, type OrderStatus } from '../../../shared/status';
import { isKnownStore } from '../../../shared/stores';
import { ELEVATOR_OPTIONS, FLOOR_OPTIONS } from '../../../shared/pricing';
import type { OrderSource } from '../../../shared/types';

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));

const money = z.number().int().min(0).max(10_000_000);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').refine((s) => !Number.isNaN(Date.parse(s)), 'Invalid date');

const floorField = z.enum(FLOOR_OPTIONS).nullish().transform((v) => v ?? null);
const elevatorField = z.enum(ELEVATOR_OPTIONS).nullish().transform((v) => v ?? null);

const contactFields = {
  clientName: z.string().trim().min(1, 'Client name is required').max(120),
  phone: optionalText(40),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(200)
    .nullish()
    .transform((v) => (v ? v : null))
    .pipe(z.email('Invalid e-mail').nullable()),
  address: z.string().trim().min(1, 'Address is required').max(300),
};

export const createOrderSchema = z
  .object({
    ...contactFields,
    customerNotes: optionalText(2000),
    internalNotes: optionalText(4000),
    storeId: z.string().refine(isKnownStore, 'Unknown store').optional(),
    deliveryDate: isoDate.nullish(),
    apartmentFloor: floorField,
    elevator: elevatorField,
    source: z.discriminatedUnion('type', [
      z.object({ type: z.literal('list'), url: z.string().trim().min(1).max(500) }),
      z.object({ type: z.literal('items'), text: z.string().max(20_000) }),
      z.object({ type: z.literal('none') }),
    ]),
  })
  .strict();

export const intakeSchema = z
  .object({
    ...contactFields,
    listUrl: z.string().trim().min(1, 'IKEA list link is required').max(500),
    notes: optionalText(2000),
    apartmentFloor: floorField,
    elevator: elevatorField,
    requestedDate: isoDate
      .refine((d) => d >= new Date(Date.now() - 86_400_000).toISOString().slice(0, 10), 'The date is in the past')
      .nullish(),
    website: z.string().max(200).optional(), // honeypot: real users never fill it
    idempotencyKey: z.string().uuid().optional(),
  })
  .strict();

export const updateOrderSchema = z
  .object({
    version: z.number().int().positive(),
    clientName: contactFields.clientName.optional(),
    phone: contactFields.phone.optional(),
    email: contactFields.email.optional(),
    address: contactFields.address.optional(),
    customerNotes: optionalText(2000).optional(),
    internalNotes: optionalText(4000).optional(),
    customerListUrl: optionalText(500).optional(),
    workingListUrl: optionalText(500).optional(),
    storeId: z.string().refine(isKnownStore, 'Unknown store').optional(),
    deliveryDate: isoDate.nullable().optional(),
    serviceFee: money.optional(),
    manualTotal: z.number().int().positive().max(10_000_000).nullable().optional(),
    apartmentFloor: z.enum(FLOOR_OPTIONS).nullable().optional(),
    elevator: z.enum(ELEVATOR_OPTIONS).nullable().optional(),
    /** null = use the standard fee from the client's answers; 0 = waived. */
    stairFeeOverride: money.nullable().optional(),
    shoppingDateFlag: z.enum(['FLEXIBLE', 'NEEDS_RESCHEDULE']).nullable().optional(),
    requestedDate: isoDate.nullable().optional(),
  })
  .strict();

export const statusChangeSchema = z
  .object({
    version: z.number().int().positive(),
    to: z.enum(ORDER_STATUSES),
    reason: optionalText(500),
  })
  .strict();

export const itemsSchema = z
  .object({
    items: z
      .array(z.object({ itemNo: z.string().regex(/^\d{8}$/), qty: z.number().int().min(1).max(999) }))
      .max(300),
  })
  .strict();

export interface Actor {
  id: string;
}

type ImportOutcome = { importStatus: 'ok' | 'partial' | 'failed'; error?: AppError };

export class OrdersService {
  constructor(
    private readonly db: Db,
    private readonly ikea: IkeaClient,
    private readonly market: { retailUnit: string; language: string },
  ) {}

  private checkContact(phone: string | null, email: string | null) {
    if (!phone && !email) throw badRequest('Provide a phone number or an e-mail', { field: 'phone' });
    if (phone && !/\d{6,}/.test(phone.replace(/\D/g, ''))) throw badRequest('Phone number looks incomplete', { field: 'phone' });
  }

  private parseList(url: string) {
    const ref = parseListReference(url, this.market);
    if (!ref.ok) throw new AppError(422, `LIST_${ref.error}`, ref.message, { field: 'listUrl' });
    return ref;
  }

  async create(input: z.infer<typeof createOrderSchema>, actor: Actor) {
    this.checkContact(input.phone, input.email);
    const settings = await getSettings(this.db);
    let listRef: { code: string; canonicalUrl: string } | null = null;
    let lines: ListLine[] | null = null;
    if (input.source.type === 'list') listRef = this.parseList(input.source.url);
    if (input.source.type === 'items') {
      const parsed = parseItemLines(input.source.text);
      if (parsed.errors.length > 0) throw new AppError(422, 'ITEMS_INVALID', parsed.errors.join('\n'), { field: 'items' });
      if (parsed.lines.length === 0) throw new AppError(422, 'ITEMS_EMPTY', 'Add at least one article number', { field: 'items' });
      lines = parsed.lines;
    }
    const created = await withTx(this.db, async (tx) => {
      const o = await insertOrder(tx, {
        source: 'operator',
        clientName: input.clientName,
        phone: input.phone,
        phoneNormalized: normalizePhone(input.phone),
        email: input.email,
        address: input.address,
        customerNotes: input.customerNotes,
        internalNotes: input.internalNotes,
        customerListUrl: listRef?.canonicalUrl ?? null,
        customerListCode: listRef?.code ?? null,
        storeId: input.storeId ?? settings.defaultStoreId,
        deliveryDate: input.deliveryDate ?? null,
        apartmentFloor: input.apartmentFloor,
        elevator: input.elevator,
        serviceFee: settings.serviceFeeDefault,
        pricingRules: pick(settings, ['serviceFeeDefault', 'freeItemLines', 'extraItemFee', 'roundingStep', 'stairFeeFirstFloor', 'stairFeePerExtraFloor']),
        idempotencyKey: null,
      });
      await addEvent(tx, o.id, actor.id, 'created', { source: input.source.type });
      return o;
    });
    let outcome: ImportOutcome | null = null;
    if (listRef) outcome = await this.importFromCode(created.id, listRef.code, actor.id, 'customer');
    else if (lines) outcome = await this.applyLines(created.id, lines, actor.id, 'items_set');
    else await withTx(this.db, (tx) => tx.query(`UPDATE customer_order SET import_status = 'ok' WHERE id = $1`, [created.id]));
    return { ...created, importStatus: outcome?.importStatus ?? 'ok', importError: outcome?.error?.message ?? null };
  }

  /** Public order form. Verifies the list with IKEA before accepting it. */
  async intake(input: z.infer<typeof intakeSchema>) {
    const settings = await getSettings(this.db);
    if (!settings.intakeEnabled) throw new AppError(403, 'INTAKE_CLOSED', 'Online ordering is currently closed.');
    if (input.website) throw badRequest('Request rejected');
    this.checkContact(input.phone, input.email);
    if (input.idempotencyKey) {
      const existing = await findByIdempotencyKey(this.db, input.idempotencyKey);
      if (existing) return { reference: existing.number, duplicate: true };
    }
    const ref = this.parseList(input.listUrl);

    // Fetch the list first: a mistyped link must be reported to the customer,
    // while an IKEA outage must not lose the order.
    let lines: ListLine[] | null = null;
    let fetchError: AppError | null = null;
    try {
      lines = await this.ikea.getSharedList(ref.code);
      if (lines.length === 0) throw new AppError(422, 'LIST_EMPTY', 'This IKEA list is empty.', { field: 'listUrl' });
    } catch (err) {
      if (err instanceof IkeaError && err.code === 'LIST_NOT_FOUND') {
        throw new AppError(422, 'IKEA_LIST_NOT_FOUND', 'IKEA could not find this list. Please check the share link.', {
          field: 'listUrl',
        });
      }
      if (err instanceof AppError) throw err;
      fetchError = toImportError(err);
    }

    let created: { id: string; number: number };
    try {
      created = await withTx(this.db, async (tx) => {
        const o = await insertOrder(tx, {
          source: 'intake',
          clientName: input.clientName,
          phone: input.phone,
          phoneNormalized: normalizePhone(input.phone),
          email: input.email,
          address: input.address,
          customerNotes: input.notes,
          internalNotes: null,
          customerListUrl: ref.canonicalUrl,
          customerListCode: ref.code,
          storeId: settings.defaultStoreId,
          deliveryDate: null,
          requestedDate: input.requestedDate ?? null,
          apartmentFloor: input.apartmentFloor,
          elevator: input.elevator,
          serviceFee: settings.serviceFeeDefault,
          pricingRules: pick(settings, ['serviceFeeDefault', 'freeItemLines', 'extraItemFee', 'roundingStep', 'stairFeeFirstFloor', 'stairFeePerExtraFloor']),
          idempotencyKey: input.idempotencyKey ?? null,
        });
        await addEvent(tx, o.id, null, 'created', { source: 'intake' });
        return o;
      });
    } catch (err) {
      // Two concurrent submits with the same idempotency key: return the first one.
      if ((err as { code?: string }).code === '23505' && input.idempotencyKey) {
        const existing = await findByIdempotencyKey(this.db, input.idempotencyKey);
        if (existing) return { reference: existing.number, duplicate: true };
      }
      throw err;
    }
    if (lines) await this.applyLines(created.id, lines, null, 'imported', { code: ref.code, from: 'customer' });
    else if (fetchError) await this.markImportFailed(created.id, null, fetchError);
    return { reference: created.number, duplicate: false };
  }

  /** Re-imports the customer's (or the final working) list from IKEA. */
  async reimport(orderId: string, from: 'customer' | 'working', actor: Actor) {
    const order = await getOrderRow(this.db, orderId);
    if (!order) throw notFound('Order');
    const url = from === 'working' ? order.working_list_url : order.customer_list_url;
    if (!url) throw new AppError(422, 'NO_LIST', from === 'working' ? 'No final list link is set' : 'No customer list link is set');
    const ref = this.parseList(url);
    const outcome = await this.importFromCode(orderId, ref.code, actor.id, from);
    if (outcome.error) throw outcome.error;
    return outcome;
  }

  async setItems(orderId: string, items: { itemNo: string; qty: number }[], actor: Actor) {
    const order = await getOrderRow(this.db, orderId);
    if (!order) throw notFound('Order');
    const merged = new Map<string, number>();
    for (const i of items) merged.set(i.itemNo, (merged.get(i.itemNo) ?? 0) + i.qty);
    const outcome = await this.applyLines(orderId, [...merged].map(([itemNo, qty]) => ({ itemNo, qty })), actor.id, 'items_set');
    if (outcome.error) throw outcome.error;
    return outcome;
  }

  private async importFromCode(orderId: string, code: string, actorId: string | null, from: 'customer' | 'working') {
    let lines: ListLine[];
    try {
      lines = await this.ikea.getSharedList(code);
    } catch (err) {
      const error = toImportError(err);
      await this.markImportFailed(orderId, actorId, error);
      return { importStatus: 'failed', error } satisfies ImportOutcome;
    }
    if (lines.length === 0) {
      const error = new AppError(422, 'LIST_EMPTY', 'This IKEA list is empty.');
      await this.markImportFailed(orderId, actorId, error);
      return { importStatus: 'failed', error } satisfies ImportOutcome;
    }
    return this.applyLines(orderId, lines, actorId, 'imported', { code, from });
  }

  /** Item metadata including nested combinations, fetched level by level (max 12, like Stable). */
  private async fetchProductTree(storeId: string, itemNos: string[]) {
    const opts = { retailUnit: this.market.retailUnit };
    const meta = indexProductData(await this.ikea.getItemsMeta(storeId, itemNos), storeId, opts);
    const requested = new Set(itemNos);
    for (let depth = 0; depth < 12; depth += 1) {
      const missing = missingChildNumbers(meta).filter((n) => !requested.has(n));
      if (missing.length === 0) break;
      missing.forEach((n) => requested.add(n));
      for (const [k, v] of indexProductData(await this.ikea.getItemsMeta(storeId, missing), storeId, opts)) meta.set(k, v);
    }
    return meta;
  }

  /** Fetches IKEA metadata for lines (outside any DB transaction) and stores the result. */
  private async applyLines(
    orderId: string,
    lines: ListLine[],
    actorId: string | null,
    eventType: 'imported' | 'items_set',
    eventData: Record<string, unknown> = {},
  ): Promise<ImportOutcome> {
    const order = await getOrderRow(this.db, orderId);
    if (!order) throw notFound('Order');
    let content: ReturnType<typeof buildOrderContent>;
    try {
      const meta = await this.fetchProductTree(order.store_id, lines.map((l) => l.itemNo));
      content = buildOrderContent(lines, meta);
    } catch (err) {
      const error = toImportError(err);
      await this.markImportFailed(orderId, actorId, error);
      return { importStatus: 'failed', error };
    }
    const notFoundCount = content.items.filter((i) => !i.found).length;
    const importStatus = notFoundCount > 0 ? 'partial' : 'ok';
    const now = new Date();
    await withTx(this.db, async (tx) => {
      await getOrderRow(tx, orderId, true);
      await replaceContent(tx, orderId, content.items, content.pickLines, now);
      await tx.query(
        `UPDATE customer_order SET import_status = $2, import_error = $3, imported_at = $4, availability_checked_at = $4,
                version = version + 1 WHERE id = $1`,
        [orderId, importStatus, notFoundCount > 0 ? `${notFoundCount} item(s) not found in the IKEA catalog` : null, now],
      );
      await refreshTotals(tx, orderId);
      await addEvent(tx, orderId, actorId, eventType, {
        ...eventData,
        lines: content.items.length,
        notFound: notFoundCount,
        stockIssues:
          content.pickLines.filter((p) => p.stockStatus !== 'OK').length + content.items.filter((i) => i.setStockStatus).length,
      });
    });
    return { importStatus };
  }

  private async markImportFailed(orderId: string, actorId: string | null, error: AppError) {
    await withTx(this.db, async (tx) => {
      await tx.query(`UPDATE customer_order SET import_status = 'failed', import_error = $2, updated_at = now() WHERE id = $1`, [
        orderId,
        error.message,
      ]);
      await addEvent(tx, orderId, actorId, 'import_failed', { code: error.code, message: error.message });
    });
  }

  /** Refreshes store stock and locations for every article in the pick list. */
  async recheckAvailability(orderId: string, actor: Actor) {
    const order = await getOrderRow(this.db, orderId);
    if (!order) throw notFound('Order');
    const { rows: lines } = await this.db.query<{ id: number; item_no: string; qty_required: number }>(
      'SELECT id, item_no, qty_required FROM order_pick_line WHERE order_id = $1',
      [orderId],
    );
    if (lines.length === 0) throw new AppError(422, 'NOTHING_TO_CHECK', 'This order has no items yet');
    const { rows: sets } = await this.db.query<{ id: number; item_no: string; qty: number }>(
      `SELECT id, item_no, qty FROM order_item WHERE order_id = $1 AND item_type = 'SPR'`,
      [orderId],
    );
    let meta: ReturnType<typeof indexProductData>;
    try {
      meta = indexProductData(
        await this.ikea.getItemsMeta(order.store_id, [...lines.map((l) => l.item_no), ...sets.map((s) => s.item_no)]),
        order.store_id,
        { retailUnit: this.market.retailUnit },
      );
    } catch (err) {
      throw toImportError(err);
    }
    const now = new Date();
    let issues = 0;
    await withTx(this.db, async (tx) => {
      await getOrderRow(tx, orderId, true);
      for (const l of lines) {
        const m = meta.get(l.item_no);
        const status = stockStatus(m, l.qty_required);
        if (status !== 'OK') issues += 1;
        const loc = m ? resolveLocation(m.locations) : null;
        await tx.query(
          `UPDATE order_pick_line SET stock = $2, stock_status = $3, checked_at = $4,
                  location_kind = COALESCE($5, location_kind), location_label = COALESCE($6, location_label),
                  aisle = CASE WHEN $5::text IS NULL THEN aisle ELSE $7 END,
                  bin = CASE WHEN $5::text IS NULL THEN bin ELSE $8 END
            WHERE id = $1`,
          [
            l.id,
            m?.stock ?? null,
            status,
            now,
            loc && loc.kind !== 'NONE' ? loc.kind : null,
            loc && loc.kind !== 'NONE' ? loc.label : null,
            loc?.aisle ?? null,
            loc?.bin ?? null,
          ],
        );
      }
      for (const s of sets) {
        const m = meta.get(s.item_no);
        const status = setStockStatus(m, s.qty);
        if (status) issues += 1;
        await tx.query('UPDATE order_item SET set_stock_status = $2, set_stock = $3 WHERE id = $1', [s.id, status, status ? (m?.stock ?? null) : null]);
      }
      await tx.query('UPDATE customer_order SET availability_checked_at = $2, version = version + 1 WHERE id = $1', [orderId, now]);
      await refreshTotals(tx, orderId);
      await addEvent(tx, orderId, actor.id, 'availability_checked', { articles: lines.length, stockIssues: issues });
    });
    return { checkedAt: now.toISOString(), stockIssues: issues };
  }

  async update(orderId: string, patch: z.infer<typeof updateOrderSchema>, actor: Actor) {
    const { version, ...fields } = patch;
    let storeChanged = false;
    await withTx(this.db, async (tx) => {
      const order = await getOrderRow(tx, orderId, true);
      if (!order) throw notFound('Order');
      if (order.version !== version) throw versionConflict();
      const phone = fields.phone !== undefined ? fields.phone : order.phone;
      const email = fields.email !== undefined ? fields.email : order.email;
      this.checkContact(phone, email);

      const sets: string[] = [];
      const values: unknown[] = [orderId];
      const changed: string[] = [];
      const diffs: Record<string, { from: unknown; to: unknown }> = {};
      const set = (col: string, value: unknown, key: string, current: unknown) => {
        if (value === undefined || value === current) return;
        values.push(value);
        sets.push(`${col} = $${values.length}`);
        changed.push(key);
        // Values are recorded only for non-personal fields; personal data stays in the order row.
        if (['serviceFee', 'manualTotal', 'stairFeeOverride', 'apartmentFloor', 'elevator', 'deliveryDate', 'requestedDate', 'shoppingDateFlag', 'storeId'].includes(key)) {
          diffs[key] = { from: current, to: value };
        }
      };
      set('client_name', fields.clientName, 'clientName', order.client_name);
      set('phone', fields.phone, 'phone', order.phone);
      if (fields.phone !== undefined && fields.phone !== order.phone) set('phone_normalized', normalizePhone(fields.phone), 'phoneNormalized', order.phone_normalized);
      set('email', fields.email, 'email', order.email);
      set('address', fields.address, 'address', order.address);
      set('customer_notes', fields.customerNotes, 'customerNotes', order.customer_notes);
      set('internal_notes', fields.internalNotes, 'internalNotes', order.internal_notes);
      if (fields.customerListUrl !== undefined && fields.customerListUrl !== order.customer_list_url) {
        const ref = fields.customerListUrl ? this.parseList(fields.customerListUrl) : null;
        set('customer_list_url', ref?.canonicalUrl ?? null, 'customerListUrl', order.customer_list_url);
        set('customer_list_code', ref?.code ?? null, 'customerListCode', order.customer_list_code);
      }
      if (fields.workingListUrl !== undefined && fields.workingListUrl !== order.working_list_url) {
        const ref = fields.workingListUrl ? this.parseList(fields.workingListUrl) : null;
        set('working_list_url', ref?.canonicalUrl ?? null, 'workingListUrl', order.working_list_url);
      }
      set('store_id', fields.storeId, 'storeId', order.store_id);
      storeChanged = fields.storeId !== undefined && fields.storeId !== order.store_id;
      set('delivery_date', fields.deliveryDate, 'deliveryDate', order.delivery_date);
      set('service_fee', fields.serviceFee, 'serviceFee', order.service_fee);
      set('manual_total', fields.manualTotal, 'manualTotal', order.manual_total);
      set('apartment_floor', fields.apartmentFloor, 'apartmentFloor', order.apartment_floor);
      set('elevator', fields.elevator, 'elevator', order.elevator);
      set('stair_fee_override', fields.stairFeeOverride, 'stairFeeOverride', order.stair_fee_override);
      set('shopping_date_flag', fields.shoppingDateFlag, 'shoppingDateFlag', order.shopping_date_flag);
      set('requested_date', fields.requestedDate, 'requestedDate', order.requested_date);
      if (sets.length === 0) return;
      await tx.query(`UPDATE customer_order SET ${sets.join(', ')}, version = version + 1, updated_at = now() WHERE id = $1`, values);
      await refreshTotals(tx, orderId);
      await addEvent(tx, orderId, actor.id, 'updated', { fields: changed, changes: diffs });
    });
    if (storeChanged) {
      // Stock is per store: refresh it right away, but never fail the edit because of IKEA.
      await this.recheckAvailability(orderId, actor).catch(() => undefined);
    }
  }

  async changeStatus(orderId: string, input: z.infer<typeof statusChangeSchema>, actor: Actor) {
    await withTx(this.db, async (tx) => {
      const order = await getOrderRow(tx, orderId, true);
      if (!order) throw notFound('Order');
      if (order.version !== input.version) throw versionConflict();
      const from = order.status;
      if (from === input.to) return;
      if (!canTransition(from, input.to)) {
        throw conflict('INVALID_TRANSITION', `Cannot move an order from ${from} to ${input.to}`);
      }
      if (transitionNeedsReason(from, input.to) && !input.reason) {
        throw new AppError(422, 'REASON_REQUIRED', 'Please give a reason for this change', { field: 'reason' });
      }
      await tx.query('UPDATE customer_order SET status = $2, version = version + 1, updated_at = now() WHERE id = $1', [
        orderId,
        input.to satisfies OrderStatus,
      ]);
      await refreshTotals(tx, orderId);
      await addEvent(tx, orderId, actor.id, 'status_changed', { from, to: input.to, reason: input.reason });
    });
  }

  async setPicked(orderId: string, pickLineId: number, picked: boolean, actor: Actor) {
    const { rowCount } = await this.db.query(
      'UPDATE order_pick_line SET picked = $3 WHERE order_id = $1 AND id = $2',
      [orderId, pickLineId, picked],
    );
    if (!rowCount) throw notFound('Pick line');
    void actor;
  }
}

function versionConflict() {
  return conflict('VERSION_CONFLICT', 'This order was changed by someone else. Reload it and try again.');
}

function toImportError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  if (err instanceof IkeaError) {
    if (err.code === 'LIST_NOT_FOUND') return new AppError(422, 'IKEA_LIST_NOT_FOUND', err.message);
    if (err.code === 'UPSTREAM_CONTRACT') return new AppError(502, 'IKEA_CONTRACT_CHANGED', `IKEA changed its data format: ${err.message}`);
    if (err.code === 'BAD_REQUEST') return new AppError(502, 'IKEA_REJECTED', err.message);
    return new AppError(503, 'IKEA_UNAVAILABLE', `IKEA is not responding: ${err.message}`);
  }
  throw err;
}

function pick<T extends object, K extends keyof T>(obj: T, keys: K[]): Pick<T, K> {
  const out = {} as Pick<T, K>;
  for (const k of keys) out[k] = obj[k];
  return out;
}

export type { OrderSource };
