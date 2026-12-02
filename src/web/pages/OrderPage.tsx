import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, errorMessage } from '../api';
import { ErrorAlert, Field, Modal, StatusBadge, StockChip, useToast } from '../components/ui';
import { formatItemNo, parseItemLines, parseListReference } from '../../shared/ikea-ref';
import { buildClientMessage, formatDate, formatDateTime } from '../../shared/message';
import { agorotToShekels, formatILS, parseShekelInput } from '../../shared/money';
import { telLink, whatsappLink } from '../../shared/phone';
import { STATUS_LABELS, TRANSITIONS, transitionNeedsReason, type OrderStatus } from '../../shared/status';
import { IL_STORES, storeName } from '../../shared/stores';
import { ELEVATOR_OPTIONS, FLOOR_OPTIONS, type ApartmentFloor, type ElevatorAnswer } from '../../shared/pricing';
import { DATE_FLAG_LABELS, ELEVATOR_LABELS, FLOOR_LABELS } from '../labels';
import type { AppSettings, LocationKind, OrderDetail, OrderEventDto, PickLineDto, ShoppingDateFlag, StoreInfo } from '../../shared/types';

type OrderResponse = { order: OrderDetail };

const FORWARD: Partial<Record<OrderStatus, OrderStatus>> = {
  NEW: 'CONFIRMED',
  REVIEWING: 'CONFIRMED',
  CONFIRMED: 'PURCHASED',
  PURCHASED: 'DELIVERED',
};
const ACTION_LABEL: Record<OrderStatus, string> = {
  NEW: 'Back to new',
  REVIEWING: 'Mark reviewing',
  CONFIRMED: 'Confirm order',
  PURCHASED: 'Mark purchased',
  DELIVERED: 'Mark delivered',
  CANCELLED: 'Cancel order',
};

export function OrderPage() {
  const { id = '' } = useParams();
  const qc = useQueryClient();
  const toast = useToast();
  const orderQuery = useQuery({
    queryKey: ['order', id],
    queryFn: ({ signal }) => api<OrderResponse>(`/api/orders/${id}`, { signal }),
  });
  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: () => api<{ settings: AppSettings; stores: StoreInfo[] }>('/api/settings'),
    staleTime: 5 * 60_000,
  });

  const applyOrder = (order: OrderDetail) => {
    qc.setQueryData<OrderResponse>(['order', id], { order });
    void qc.invalidateQueries({ queryKey: ['orders'] });
  };
  const onError = (err: unknown) => {
    toast(errorMessage(err), 'error');
    if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') void orderQuery.refetch();
  };

  if (orderQuery.isPending) return <main className="page"><div className="skeleton" /></main>;
  if (orderQuery.isError) {
    return (
      <main className="page">
        <Link to="/orders">← Orders</Link>
        <div style={{ marginTop: 12 }}>
          <ErrorAlert error={orderQuery.error} onRetry={() => void orderQuery.refetch()} />
        </div>
      </main>
    );
  }
  const order = orderQuery.data.order;
  const settings = settingsQuery.data?.settings;
  const ctx = { order, applyOrder, onError };

  return (
    <main className="page">
      <Link to="/orders" className="btn btn--ghost btn--sm" style={{ marginLeft: -10 }}>
        ← Orders
      </Link>
      <div className="detail-title">
        <div>
          <p className="eyebrow">
            Order #{order.number} · {formatDateTime(order.createdAt)} · {order.source === 'intake' ? 'online form' : 'added by operator'}
          </p>
          <h1>{order.clientName}</h1>
        </div>
        <StatusBadge status={order.status} />
      </div>

      <div className="stack">
        <Alerts {...ctx} />
        <StatusActions {...ctx} />
        <div className="detail-layout">
          <div className="stack">
            <ItemsCard {...ctx} />
            <PickListCard {...ctx} />
            <HistoryCard events={order.events} />
          </div>
          <div className="stack detail-side">
            <ClientCard {...ctx} />
            <TotalsCard {...ctx} />
            {settings ? <MessageCard order={order} settings={settings} /> : null}
            <ListsCard {...ctx} />
            <NotesCard {...ctx} />
          </div>
        </div>
      </div>
    </main>
  );
}

interface Ctx {
  order: OrderDetail;
  applyOrder: (o: OrderDetail) => void;
  onError: (err: unknown) => void;
}

function Card({ title, actions, children, slot }: { title: string; actions?: ReactNode; children: ReactNode; slot: string }) {
  return (
    <section className={`card slot-${slot}`}>
      <div className="card__head">
        <h2>{title}</h2>
        {actions}
      </div>
      <div className="card__body">{children}</div>
    </section>
  );
}

function Alerts({ order, applyOrder, onError }: Ctx) {
  const reimport = useMutation({
    mutationFn: () => api<OrderResponse>(`/api/orders/${order.id}/import`, { method: 'POST', body: { from: 'customer' } }),
    onSuccess: (r) => applyOrder(r.order),
    onError,
  });
  return (
    <>
      {order.importStatus === 'failed' ? (
        <div className="alert alert--danger" role="alert">
          <p>
            <strong>IKEA list could not be loaded.</strong> {order.importError}
          </p>
          {order.customerListUrl ? (
            <button type="button" className="btn btn--sm" onClick={() => reimport.mutate()} disabled={reimport.isPending}>
              {reimport.isPending ? 'Loading…' : 'Retry'}
            </button>
          ) : null}
        </div>
      ) : null}
      {order.importStatus === 'partial' ? (
        <div className="alert alert--warn">
          <p>{order.importError}. Check the items marked in red.</p>
        </div>
      ) : null}
      {order.duplicates.length > 0 ? (
        <div className="alert alert--info">
          <p>
            Possible duplicate:{' '}
            {order.duplicates.map((d, i) => (
              <span key={d.id}>
                {i > 0 ? ', ' : ''}
                <Link to={`/orders/${d.id}`}>#{d.number}</Link> ({STATUS_LABELS[d.status]})
              </span>
            ))}{' '}
            — same list or phone within 14 days.
          </p>
        </div>
      ) : null}
    </>
  );
}

function StatusActions({ order, applyOrder, onError }: Ctx) {
  const [pending, setPending] = useState<OrderStatus | null>(null);
  const [reason, setReason] = useState('');
  const mutation = useMutation({
    mutationFn: (v: { to: OrderStatus; reason?: string }) =>
      api<OrderResponse>(`/api/orders/${order.id}/status`, { method: 'POST', body: { version: order.version, ...v } }),
    onSuccess: (r) => {
      applyOrder(r.order);
      setPending(null);
      setReason('');
    },
    onError,
  });
  const allowed = TRANSITIONS[order.status];
  const forward = FORWARD[order.status];
  const go = (to: OrderStatus) => {
    if (transitionNeedsReason(order.status, to)) setPending(to);
    else mutation.mutate({ to });
  };
  function submitReason(e: FormEvent) {
    e.preventDefault();
    if (pending && reason.trim()) mutation.mutate({ to: pending, reason: reason.trim() });
  }
  return (
    <div className="btn-row">
      {forward && allowed.includes(forward) ? (
        <button type="button" className="btn btn--primary" onClick={() => go(forward)} disabled={mutation.isPending}>
          {ACTION_LABEL[forward]}
        </button>
      ) : null}
      {allowed
        .filter((s) => s !== forward)
        .map((s) => (
          <button
            key={s}
            type="button"
            className={`btn${s === 'CANCELLED' ? ' btn--danger' : ''}`}
            onClick={() => go(s)}
            disabled={mutation.isPending}
          >
            {order.status === 'CANCELLED' && s === 'NEW' ? 'Reopen order' : order.status === 'DELIVERED' ? 'Reopen (purchased)' : ACTION_LABEL[s]}
          </button>
        ))}
      <Modal open={pending !== null} onClose={() => setPending(null)} title={pending ? `${ACTION_LABEL[pending]}` : ''}>
        <form onSubmit={submitReason} style={{ padding: 0 }}>
          <Field label="Reason (saved in history)" htmlFor="reason">
            <textarea id="reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} autoFocus />
          </Field>
          <div className="btn-row">
            <button type="submit" className="btn btn--primary" disabled={!reason.trim() || mutation.isPending}>
              Confirm
            </button>
            <button type="button" className="btn" onClick={() => setPending(null)}>
              Back
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

function usePatch({ order, applyOrder, onError }: Ctx, onDone?: () => void) {
  return useMutation({
    mutationFn: (patch: Record<string, unknown>) =>
      api<OrderResponse>(`/api/orders/${order.id}`, { method: 'PATCH', body: { version: order.version, ...patch } }),
    onSuccess: (r) => {
      applyOrder(r.order);
      onDone?.();
    },
    onError,
  });
}

function ClientCard(ctx: Ctx) {
  const { order } = ctx;
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState(() => clientForm(order));
  const patch = usePatch(ctx, () => setEditing(false));
  const open = () => {
    setForm(clientForm(order));
    setEditing(true);
  };
  const isEmail = !!order.email;
  return (
    <Card
      slot="client"
      title="Client"
      actions={
        <button type="button" className="btn btn--sm" onClick={open}>
          Edit
        </button>
      }
    >
      <div className="rows">
        <div className="row">
          <span>Phone</span>
          <span>{order.phone ? <a href={telLink(order.phone)}>{order.phone}</a> : '—'}</span>
        </div>
        {isEmail ? (
          <div className="row">
            <span>E-mail</span>
            <span>
              <a href={`mailto:${order.email}`}>{order.email}</a>
            </span>
          </div>
        ) : null}
        <div className="row">
          <span>Address</span>
          <span>{order.address}</span>
        </div>
        <div className="row">
          <span>Shopping date</span>
          <strong>{order.deliveryDate ? formatDate(order.deliveryDate) : 'Not scheduled'}</strong>
        </div>
        {order.requestedDate ? (
          <div className="row">
            <span>Client asked for</span>
            <span>{formatDate(order.requestedDate)}</span>
          </div>
        ) : null}
        {order.shoppingDateFlag ? (
          <div className="row">
            <span>Date note</span>
            <span>{DATE_FLAG_LABELS[order.shoppingDateFlag]}</span>
          </div>
        ) : null}
        <div className="row">
          <span>Floor · elevator</span>
          <span>
            {order.apartmentFloor ? FLOOR_LABELS[order.apartmentFloor] : 'Floor unknown'} ·{' '}
            {order.elevator ? `elevator: ${ELEVATOR_LABELS[order.elevator].toLowerCase()}` : 'elevator unknown'}
          </span>
        </div>
        <div className="row">
          <span>IKEA store</span>
          <span>{storeName(order.storeId)}</span>
        </div>
      </div>
      {order.phone && !order.phoneNormalized ? (
        <p className="hint" style={{ color: 'var(--warn)', fontSize: 13 }}>
          This phone number cannot be used for WhatsApp. Check the digits.
        </p>
      ) : null}
      <Modal open={editing} onClose={() => setEditing(false)} title="Edit client & delivery">
        <form
          style={{ padding: 0 }}
          onSubmit={(e) => {
            e.preventDefault();
            patch.mutate({
              clientName: form.clientName,
              phone: form.phone || null,
              email: form.email || null,
              address: form.address,
              deliveryDate: form.deliveryDate || null,
              requestedDate: form.requestedDate || null,
              shoppingDateFlag: form.shoppingDateFlag || null,
              apartmentFloor: form.apartmentFloor || null,
              elevator: form.elevator || null,
              storeId: form.storeId,
            });
          }}
        >
          <Field label="Name" htmlFor="c-name">
            <input id="c-name" className="input" value={form.clientName} onChange={(e) => setForm({ ...form, clientName: e.target.value })} required maxLength={120} />
          </Field>
          <div className="grid-2">
            <Field label="Phone" htmlFor="c-phone">
              <input id="c-phone" className="input" type="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} maxLength={40} />
            </Field>
            <Field label="E-mail" htmlFor="c-email">
              <input id="c-email" className="input" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} maxLength={200} />
            </Field>
          </div>
          <Field label="Address" htmlFor="c-address">
            <textarea id="c-address" className="input" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} required maxLength={300} />
          </Field>
          <div className="grid-2">
            <Field label="Floor" htmlFor="c-floor">
              <select id="c-floor" className="input" value={form.apartmentFloor} onChange={(e) => setForm({ ...form, apartmentFloor: e.target.value as ApartmentFloor | '' })}>
                <option value="">Unknown</option>
                {FLOOR_OPTIONS.map((f) => (
                  <option key={f} value={f}>
                    {FLOOR_LABELS[f]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Elevator to that floor" htmlFor="c-elevator">
              <select id="c-elevator" className="input" value={form.elevator} onChange={(e) => setForm({ ...form, elevator: e.target.value as ElevatorAnswer | '' })}>
                <option value="">Unknown</option>
                {ELEVATOR_OPTIONS.map((v) => (
                  <option key={v} value={v}>
                    {ELEVATOR_LABELS[v]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Date the client asked for" htmlFor="c-req">
              <input id="c-req" className="input" type="date" value={form.requestedDate} onChange={(e) => setForm({ ...form, requestedDate: e.target.value })} />
            </Field>
            <Field label="Date note" htmlFor="c-flag">
              <select id="c-flag" className="input" value={form.shoppingDateFlag} onChange={(e) => setForm({ ...form, shoppingDateFlag: e.target.value as ShoppingDateFlag | '' })}>
                <option value="">—</option>
                {(Object.keys(DATE_FLAG_LABELS) as ShoppingDateFlag[]).map((f) => (
                  <option key={f} value={f}>
                    {DATE_FLAG_LABELS[f]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Confirmed IKEA shopping date" htmlFor="c-date">
              <input id="c-date" className="input" type="date" value={form.deliveryDate} onChange={(e) => setForm({ ...form, deliveryDate: e.target.value })} />
            </Field>
            <Field label="IKEA store" htmlFor="c-store" hint="Changing the store re-checks stock">
              <select id="c-store" className="input" value={form.storeId} onChange={(e) => setForm({ ...form, storeId: e.target.value })}>
                {IL_STORES.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          {patch.isError ? <ErrorAlert error={patch.error} /> : null}
          <div className="btn-row" style={{ marginTop: 12 }}>
            <button type="submit" className="btn btn--primary" disabled={patch.isPending}>
              {patch.isPending ? 'Saving…' : 'Save'}
            </button>
            <button type="button" className="btn" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </form>
      </Modal>
    </Card>
  );
}

const clientForm = (o: OrderDetail) => ({
  clientName: o.clientName,
  phone: o.phone ?? '',
  email: o.email ?? '',
  address: o.address,
  deliveryDate: o.deliveryDate ?? '',
  requestedDate: o.requestedDate ?? '',
  shoppingDateFlag: (o.shoppingDateFlag ?? '') as ShoppingDateFlag | '',
  apartmentFloor: (o.apartmentFloor ?? '') as ApartmentFloor | '',
  elevator: (o.elevator ?? '') as ElevatorAnswer | '',
  storeId: o.storeId,
});

function TotalsCard(ctx: Ctx) {
  const { order } = ctx;
  const t = order.totals;
  const [editing, setEditing] = useState(false);
  const [fee, setFee] = useState('');
  const [manual, setManual] = useState('');
  const [stair, setStair] = useState('');
  const [error, setError] = useState<string | null>(null);
  const patch = usePatch(ctx, () => setEditing(false));
  const open = () => {
    setFee(String(agorotToShekels(order.serviceFee)));
    setManual(order.manualTotal ? String(agorotToShekels(order.manualTotal)) : '');
    setStair(order.stairFeeOverride !== null ? String(agorotToShekels(order.stairFeeOverride)) : '');
    setError(null);
    setEditing(true);
  };
  function submit(e: FormEvent) {
    e.preventDefault();
    try {
      const serviceFee = parseShekelInput(fee);
      if (serviceFee === null) throw new RangeError('Service fee is required');
      const manualTotal = parseShekelInput(manual);
      const stairFeeOverride = parseShekelInput(stair);
      patch.mutate({ serviceFee, manualTotal: manualTotal && manualTotal > 0 ? manualTotal : null, stairFeeOverride });
    } catch (err) {
      setError((err as Error).message);
    }
  }
  const rules = order.pricingRules;
  return (
    <Card
      slot="price"
      title="Price"
      actions={
        <button type="button" className="btn btn--sm" onClick={open}>
          Adjust
        </button>
      }
    >
      <div className="rows">
        <div className="row">
          <span>IKEA items ({t.itemLines} lines)</span>
          <strong>{t.unpricedLines > 0 ? `${formatILS(t.ikeaTotal)} + ?` : formatILS(t.ikeaTotal)}</strong>
        </div>
        <div className="row">
          <span>Service / delivery fee</span>
          <strong>{formatILS(t.serviceFee)}</strong>
        </div>
        <div className="row">
          <span title={`${formatILS(rules.extraItemFee)} per line above ${rules.freeItemLines}`}>
            Extra items fee
            <br />
            <small>
              {formatILS(rules.extraItemFee)} × lines over {rules.freeItemLines}
            </small>
          </span>
          <strong>{formatILS(t.extraFee)}</strong>
        </div>
        <div className="row">
          <span>
            Stair carrying
            <br />
            <small>
              {order.stairFeeOverride !== null
                ? 'set manually'
                : order.stairFeeStandard !== null
                  ? 'standard rate from floor / elevator'
                  : 'needs your decision (floor or elevator unknown)'}
            </small>
          </span>
          <strong>{t.stairFee === null ? <span className="chip chip--warn">pending</span> : formatILS(t.stairFee)}</strong>
        </div>
        {t.adjustment !== 0 ? (
          <div className="row">
            <span>Calculated total</span>
            <span>{formatILS(t.calculatedTotal)}</span>
          </div>
        ) : null}
        {t.adjustment !== 0 ? (
          <div className="row">
            <span>{t.adjustment < 0 ? 'Discount' : 'Adjustment'} (manual total)</span>
            <strong>{formatILS(t.adjustment)}</strong>
          </div>
        ) : null}
        <div className="row row--total">
          <span>Client pays</span>
          <strong>
            {formatILS(t.total)}
            {!t.final ? <span className="chip chip--warn" style={{ marginInlineStart: 6 }}>not final</span> : null}
          </strong>
        </div>
        <div className="row">
          <span>Packages</span>
          <span>{t.packagesComplete ? t.packages : `${t.packages}+ (some unknown)`}</span>
        </div>
        <div className="row">
          <span>Total weight</span>
          <span>{order.logistics.totalWeightKg !== null ? `${order.logistics.totalWeightKg} kg` : 'unknown'}</span>
        </div>
        {order.logistics.largest ? (
          <div className="row">
            <span>Longest package</span>
            <span>
              {order.logistics.largest.name} · {order.logistics.largest.maxSideCm} cm
            </span>
          </div>
        ) : null}
      </div>
      {order.logistics.oversized.length > 0 ? (
        <div className="alert alert--warn" style={{ marginTop: 8 }}>
          <p>
            Packages longer than {order.logistics.maxPackageSideCm} cm — check that they fit the vehicle:{' '}
            {order.logistics.oversized.map((o) => `${o.name} ${formatItemNo(o.itemNo)} (${o.maxSideCm} cm)`).join(', ')}
          </p>
        </div>
      ) : null}
      {t.unpricedLines > 0 ? (
        <p className="hint" style={{ color: 'var(--danger)', fontSize: 13 }}>
          {t.unpricedLines} line(s) have no IKEA price and are not included.
        </p>
      ) : null}
      <Modal open={editing} onClose={() => setEditing(false)} title="Adjust price">
        <form onSubmit={submit} style={{ padding: 0 }}>
          <Field label="Service / delivery fee, ₪" htmlFor="p-fee" hint={`Default ${formatILS(rules.serviceFeeDefault)}`}>
            <input id="p-fee" className="input" inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} />
          </Field>
          <Field
            label="Stair carrying, ₪ (optional)"
            htmlFor="p-stair"
            hint={`Leave empty for the standard rate${order.stairFeeStandard !== null ? ` (${formatILS(order.stairFeeStandard)})` : ' — not available: floor or elevator unknown'}. 0 = no charge.`}
          >
            <input id="p-stair" className="input" inputMode="decimal" value={stair} onChange={(e) => setStair(e.target.value)} />
          </Field>
          <Field label="Manual total, ₪ (optional)" htmlFor="p-manual" hint="Overrides the calculated total. Leave empty to use the calculation." error={error}>
            <input id="p-manual" className="input" inputMode="decimal" value={manual} onChange={(e) => setManual(e.target.value)} />
          </Field>
          {patch.isError ? <ErrorAlert error={patch.error} /> : null}
          <div className="btn-row">
            <button type="submit" className="btn btn--primary" disabled={patch.isPending}>
              Save
            </button>
            <button type="button" className="btn" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </form>
      </Modal>
    </Card>
  );
}

function MessageCard({ order, settings }: { order: OrderDetail; settings: AppSettings }) {
  const toast = useToast();
  const text = useMemo(
    () =>
      buildClientMessage({
        number: order.number,
        totals: order.totals,
        storeName: storeName(order.storeId),
        deliveryDate: order.deliveryDate,
        requestedDate: order.requestedDate,
        shoppingDateFlag: order.shoppingDateFlag,
        deliveryTimeText: settings.deliveryTimeText,
        availabilityCheckedAt: order.availabilityCheckedAt,
        importStatus: order.importStatus,
        pickLines: order.pickLines,
        items: order.items,
        apartmentFloor: order.apartmentFloor,
        stairFeeStandard: order.stairFeeStandard,
        workingListUrl: order.workingListUrl,
        customerListUrl: order.customerListUrl,
        businessName: settings.businessName,
        roundingStep: order.pricingRules.roundingStep,
      }),
    [order, settings],
  );
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      toast('Message copied');
    } catch {
      toast('Copy failed — select the text and copy it manually', 'error');
    }
  }
  return (
    <Card slot="message"
      title="Message to client" actions={<span className="chip">{order.workingListUrl ? 'Final list' : 'Submitted list'}</span>}>
      <pre className="message-preview" aria-label="Message preview">
        {text}
      </pre>
      <div className="btn-row">
        <button type="button" className="btn btn--primary" onClick={() => void copy()}>
          Copy
        </button>
        {order.phoneNormalized ? (
          <a className="btn" href={whatsappLink(order.phoneNormalized, text)} target="_blank" rel="noreferrer">
            WhatsApp
          </a>
        ) : null}
        {order.email ? (
          <a className="btn" href={`mailto:${order.email}?subject=${encodeURIComponent(`Your IKEA order #${order.number}`)}&body=${encodeURIComponent(text)}`}>
            E-mail
          </a>
        ) : null}
      </div>
    </Card>
  );
}

function ListsCard(ctx: Ctx) {
  const { order, applyOrder, onError } = ctx;
  const [working, setWorking] = useState(order.workingListUrl ?? '');
  const [error, setError] = useState<string | null>(null);
  const patch = usePatch(ctx);
  const reimport = useMutation({
    mutationFn: (from: 'customer' | 'working') =>
      api<OrderResponse & { importStatus: string }>(`/api/orders/${order.id}/import`, { method: 'POST', body: { from } }),
    onSuccess: (r) => applyOrder(r.order),
    onError,
  });
  function saveWorking(e: FormEvent) {
    e.preventDefault();
    if (working.trim()) {
      const ref = parseListReference(working);
      if (!ref.ok) return setError(ref.message);
    }
    setError(null);
    patch.mutate({ workingListUrl: working.trim() || null });
  }
  return (
    <Card slot="lists"
      title="IKEA lists">
      <div className="rows">
        <div className="row">
          <span>Customer list</span>
          <span>
            {order.customerListUrl ? (
              <a href={order.customerListUrl} target="_blank" rel="noreferrer">
                {order.customerListCode ?? 'Open'} ↗
              </a>
            ) : (
              '—'
            )}
          </span>
        </div>
        <div className="row">
          <span>Imported</span>
          <span>{order.importedAt ? formatDateTime(order.importedAt) : '—'}</span>
        </div>
      </div>
      <form onSubmit={saveWorking} style={{ marginTop: 12 }}>
        <Field label="Final shopping list (share link)" htmlFor="working" error={error} hint="The list you will use at checkout. Included in the client message.">
          <input id="working" className="input" value={working} onChange={(e) => setWorking(e.target.value)} placeholder="https://www.ikea.com/il/he/favourites/lists/share/…" />
        </Field>
        <div className="btn-row">
          <button type="submit" className="btn btn--sm" disabled={patch.isPending || working.trim() === (order.workingListUrl ?? '')}>
            Save link
          </button>
          {order.customerListUrl ? (
            <button type="button" className="btn btn--sm" onClick={() => reimport.mutate('customer')} disabled={reimport.isPending}>
              Re-import customer list
            </button>
          ) : null}
          {order.workingListUrl ? (
            <button type="button" className="btn btn--sm" onClick={() => reimport.mutate('working')} disabled={reimport.isPending}>
              Import final list
            </button>
          ) : null}
        </div>
        {reimport.isPending ? <p className="hint">Loading from IKEA…</p> : null}
      </form>
    </Card>
  );
}

function NotesCard(ctx: Ctx) {
  const { order } = ctx;
  const [notes, setNotes] = useState(order.internalNotes ?? '');
  const patch = usePatch(ctx);
  return (
    <Card slot="notes"
      title="Notes">
      {order.customerNotes ? (
        <>
          <p className="eyebrow">From client</p>
          <p style={{ whiteSpace: 'pre-wrap', marginTop: 0 }}>{order.customerNotes}</p>
        </>
      ) : null}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          patch.mutate({ internalNotes: notes.trim() || null });
        }}
      >
        <Field label="Internal notes (not sent to the client)" htmlFor="internal">
          <textarea id="internal" className="input" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={4000} />
        </Field>
        <button type="submit" className="btn btn--sm" disabled={patch.isPending || notes.trim() === (order.internalNotes ?? '')}>
          Save notes
        </button>
      </form>
    </Card>
  );
}

function ItemsCard({ order, applyOrder, onError }: Ctx) {
  const [editing, setEditing] = useState(false);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [addText, setAddText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (items: { itemNo: string; qty: number }[]) =>
      api<OrderResponse>(`/api/orders/${order.id}/items`, { method: 'PUT', body: { items } }),
    onSuccess: (r) => {
      applyOrder(r.order);
      setEditing(false);
    },
    onError,
  });
  const start = () => {
    setQty(Object.fromEntries(order.items.map((i) => [i.itemNo, String(i.qty)])));
    setAddText('');
    setError(null);
    setEditing(true);
  };
  function submit() {
    const items: { itemNo: string; qty: number }[] = [];
    for (const i of order.items) {
      const raw = qty[i.itemNo] ?? '0';
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 0 || n > 999) return setError(`Quantity for ${formatItemNo(i.itemNo)} must be 0–999`);
      if (n > 0) items.push({ itemNo: i.itemNo, qty: n });
    }
    const added = parseItemLines(addText);
    if (added.errors.length) return setError(added.errors.join(' '));
    for (const a of added.lines) {
      const existing = items.find((i) => i.itemNo === a.itemNo);
      if (existing) existing.qty = Math.min(999, existing.qty + a.qty);
      else items.push(a);
    }
    if (items.length === 0) return setError('An order needs at least one item');
    setError(null);
    save.mutate(items);
  }
  return (
    <Card
      slot="items"
      title={`Items · ${order.items.length}`}
      actions={
        editing ? null : (
          <button type="button" className="btn btn--sm" onClick={start}>
            Edit items
          </button>
        )
      }
    >
      {order.items.length === 0 ? <p className="empty">No items yet. Import a list or add article numbers.</p> : null}
      <ul className="item-list">
        {order.items.map((i) => (
          <li key={i.id} className={`item${i.found ? '' : ' item--missing'}`}>
            {i.imageUrl ? <img src={i.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="noimg">no image</span>}
            <div>
              <h3>
                {i.name} {i.itemType === 'SPR' ? <span className="chip">set · {i.children.length} parts</span> : null}{' '}
                {i.setStockStatus ? (
                  <span className={`chip chip--${i.setStockStatus.toLowerCase()}`}>
                    set {i.setStockStatus === 'OUT' ? 'not available' : `only ${i.setStock ?? 0} available`}
                  </span>
                ) : null}
              </h3>
              <p dir="auto">{i.description}</p>
              <span className="num">
                {i.itemType === 'SPR' ? 's' : ''}
                {formatItemNo(i.itemNo)} · {i.packagesPerUnit ?? '?'} pkg/unit
              </span>
            </div>
            <div className="price">
              {editing ? (
                <input
                  className="input qty-input"
                  type="number"
                  min={0}
                  max={999}
                  aria-label={`Quantity of ${i.name}`}
                  value={qty[i.itemNo] ?? ''}
                  onChange={(e) => setQty({ ...qty, [i.itemNo]: e.target.value })}
                />
              ) : (
                <>
                  <strong>{i.unitPrice !== null ? formatILS(i.unitPrice * i.qty) : '—'}</strong>
                  <small>
                    {i.qty} × {i.unitPrice !== null ? formatILS(i.unitPrice) : 'no price'}
                  </small>
                </>
              )}
            </div>
          </li>
        ))}
      </ul>
      {editing ? (
        <div style={{ marginTop: 12 }}>
          <Field label="Add articles" htmlFor="add-items" hint="One per line: 202.074.10 x2 (set quantity 0 above to remove)" error={error}>
            <textarea id="add-items" className="input" value={addText} onChange={(e) => setAddText(e.target.value)} placeholder={'202.074.10 x2\n595.527.87'} />
          </Field>
          <div className="btn-row">
            <button type="button" className="btn btn--primary" onClick={submit} disabled={save.isPending}>
              {save.isPending ? 'Checking with IKEA…' : 'Save items'}
            </button>
            <button type="button" className="btn" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}
    </Card>
  );
}

const GROUPS: { kind: LocationKind; title: string }[] = [
  { kind: 'DEPARTMENT', title: 'Market hall & departments' },
  { kind: 'AISLE', title: 'Self-serve · aisle / bin' },
  { kind: 'STAFF', title: 'Ask staff · warehouse pick-up' },
  { kind: 'NONE', title: 'No location' },
];

function PickListCard({ order, applyOrder, onError }: Ctx) {
  const qc = useQueryClient();
  const recheck = useMutation({
    mutationFn: () => api<OrderResponse>(`/api/orders/${order.id}/availability`, { method: 'POST' }),
    onSuccess: (r) => applyOrder(r.order),
    onError,
  });
  const setPickedLocally = (lineId: number, value: boolean) =>
    qc.setQueryData<OrderResponse>(['order', order.id], (old) =>
      old ? { order: { ...old.order, pickLines: old.order.pickLines.map((p) => (p.id === lineId ? { ...p, picked: value } : p)) } } : old,
    );
  // React state (synchronous) holds a tick until the server confirms it; the query cache is updated afterwards.
  const [pending, setPending] = useState<Record<number, boolean>>({});
  const clearPending = (lineId: number) =>
    setPending((cur) => {
      const next = { ...cur };
      delete next[lineId];
      return next;
    });
  const toggle = useMutation({
    mutationFn: (v: { line: PickLineDto; picked: boolean }) =>
      api(`/api/orders/${order.id}/pick-lines/${v.line.id}`, { method: 'PATCH', body: { picked: v.picked } }),
    onSuccess: (_r, v) => {
      setPickedLocally(v.line.id, v.picked);
      clearPending(v.line.id);
    },
    onError: (err, v) => {
      clearPending(v.line.id);
      onError(err);
      void qc.invalidateQueries({ queryKey: ['order', order.id] });
    },
  });
  const isPicked = (p: PickLineDto) => pending[p.id] ?? p.picked;
  const picked = order.pickLines.filter(isPicked).length;
  const issues = order.pickLines.filter((p) => p.stockStatus !== 'OK');
  return (
    <Card
      slot="pick"
      title={`Pick list · ${picked}/${order.pickLines.length}`}
      actions={
        order.pickLines.length > 0 ? (
          <button type="button" className="btn btn--sm" onClick={() => recheck.mutate()} disabled={recheck.isPending}>
            {recheck.isPending ? 'Checking…' : 'Re-check stock'}
          </button>
        ) : null
      }
    >
      <p className="hint" style={{ marginTop: 0, color: 'var(--muted)', fontSize: 13 }}>
        {storeName(order.storeId)} · checked {order.availabilityCheckedAt ? formatDateTime(order.availabilityCheckedAt) : 'never'}
      </p>
      {issues.length > 0 ? (
        <div className="alert alert--danger" style={{ marginBottom: 8 }}>
          <p>
            {issues.length} article(s) with stock problems: {issues.map((i) => i.name).join(', ')}
          </p>
        </div>
      ) : order.pickLines.length > 0 ? (
        <div className="alert alert--ok" style={{ marginBottom: 8 }}>
          <p>All articles are in stock.</p>
        </div>
      ) : null}
      {GROUPS.map((g) => {
        const lines = order.pickLines.filter((p) => p.locationKind === g.kind);
        if (lines.length === 0) return null;
        return (
          <div key={g.kind} className="pick-group">
            <h3>{g.title}</h3>
            <ul className="pick-list">
              {lines.map((p) => (
                <li key={p.id} className={`pick${isPicked(p) ? ' pick--picked' : ''}`}>
                  <input
                    type="checkbox"
                    checked={isPicked(p)}
                    aria-label={`Picked ${p.name} ${formatItemNo(p.itemNo)}`}
                    onChange={(e) => {
                      const value = e.target.checked;
                      setPending((cur) => ({ ...cur, [p.id]: value }));
                      toggle.mutate({ line: p, picked: value });
                    }}
                  />
                  <div>
                    <div className="pick__name">
                      {p.name} <small>× {p.qtyRequired}</small>
                    </div>
                    <small dir="auto" style={{ display: 'block' }}>{p.description}</small>
                    <div className="meta">
                      <span className="chip">{formatItemNo(p.itemNo)}</span>
                      <StockChip status={p.stockStatus} stock={p.stock} />
                      {p.parents.length > 0 ? <span className="chip">part of {p.parents.map(formatItemNo).join(', ')}</span> : null}
                    </div>
                  </div>
                  <div className="loc">{p.locationKind === 'AISLE' ? p.locationLabel : <small>{p.locationLabel}</small>}</div>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </Card>
  );
}

function describeEvent(e: OrderEventDto): string {
  const d = e.data as Record<string, unknown>;
  switch (e.type) {
    case 'created':
      return d.source === 'intake' ? 'Order received from the online form' : 'Order created';
    case 'imported':
      return `IKEA list imported (${String(d.from ?? 'customer')}): ${d.lines} lines${Number(d.notFound) ? `, ${d.notFound} not found` : ''}, ${d.stockIssues} stock issue(s)`;
    case 'items_set':
      return `Items updated: ${d.lines} lines, ${d.stockIssues} stock issue(s)`;
    case 'import_failed':
      return `IKEA import failed: ${String(d.message ?? '')}`;
    case 'availability_checked':
      return `Stock re-checked: ${d.stockIssues} issue(s) in ${d.articles} articles`;
    case 'status_changed':
      return `Status ${STATUS_LABELS[d.from as OrderStatus] ?? d.from} → ${STATUS_LABELS[d.to as OrderStatus] ?? d.to}${d.reason ? ` — “${String(d.reason)}”` : ''}`;
    case 'updated': {
      const changes = (d.changes ?? {}) as Record<string, { from: unknown; to: unknown }>;
      const money = (v: unknown) => (typeof v === 'number' ? formatILS(v) : v === null ? 'none' : String(v));
      const parts = Object.entries(changes).map(([k, c]) =>
        k === 'serviceFee' || k === 'manualTotal' ? `${k} ${money(c.from)} → ${money(c.to)}` : `${k} → ${c.to ?? 'none'}`,
      );
      const others = ((d.fields as string[]) ?? []).filter((f) => !(f in changes) && f !== 'phoneNormalized' && f !== 'customerListCode');
      return `Edited ${[...parts, ...others].join(', ')}`;
    }
    default:
      return e.type;
  }
}

function HistoryCard({ events }: { events: OrderEventDto[] }) {
  return (
    <Card slot="history"
      title="History">
      <ol className="timeline">
        {events.map((e) => (
          <li key={e.id}>
            <time dateTime={e.at}>
              {formatDateTime(e.at)} · {e.actorName ?? 'system'}
            </time>
            <span>{describeEvent(e)}</span>
          </li>
        ))}
      </ol>
    </Card>
  );
}
