import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { api } from '../api';
import { ErrorAlert, StatusBadge } from '../components/ui';
import { formatILS } from '../../shared/money';
import { formatDate, formatDateTime } from '../../shared/message';
import { QUEUE_IDS, QUEUE_LABELS, type QueueId } from '../../shared/status';
import type { OrderSummary } from '../../shared/types';

interface ListResponse {
  orders: OrderSummary[];
  total: number;
  counts: Record<QueueId, number>;
}

const PAGE = 30;
const VISIBLE_QUEUES: QueueId[] = ['work', 'new', 'active', 'archive'];

export function OrdersPage() {
  const [params, setParams] = useSearchParams();
  const queue = (QUEUE_IDS as string[]).includes(params.get('queue') ?? '') ? (params.get('queue') as QueueId) : 'active';
  const urlQ = params.get('q') ?? '';
  const [search, setSearch] = useState(urlQ);

  // Debounce typing into the URL (keeps the search shareable and survives reloads).
  useEffect(() => {
    const t = window.setTimeout(() => {
      if (search !== urlQ) {
        const next = new URLSearchParams(params);
        if (search) next.set('q', search);
        else next.delete('q');
        setParams(next, { replace: true });
      }
    }, 300);
    return () => window.clearTimeout(t);
  }, [search, urlQ, params, setParams]);

  const query = useInfiniteQuery({
    queryKey: ['orders', queue, urlQ],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) =>
      api<ListResponse>(`/api/orders?queue=${queue}&limit=${PAGE}&offset=${pageParam}${urlQ ? `&q=${encodeURIComponent(urlQ)}` : ''}`, {
        signal,
      }),
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((n, p) => n + p.orders.length, 0);
      return loaded < last.total ? loaded : undefined;
    },
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  });

  const orders = query.data?.pages.flatMap((p) => p.orders) ?? [];
  const counts = query.data?.pages[0]?.counts;
  const total = query.data?.pages[0]?.total ?? 0;

  function selectQueue(q: QueueId) {
    const next = new URLSearchParams(params);
    next.set('queue', q);
    setParams(next);
  }

  return (
    <main className="page">
      <div className="page-head">
        <div>
          <p className="eyebrow">Current queue</p>
          <h1>{QUEUE_LABELS[queue]} orders</h1>
        </div>
        <Link to="/orders/new" className="btn btn--brand">
          + New order
        </Link>
      </div>

      <div className="toolbar">
        <div className="segmented" role="group" aria-label="Order queues">
          {VISIBLE_QUEUES.map((q) => (
            <button key={q} type="button" aria-pressed={q === queue} onClick={() => selectQueue(q)}>
              {QUEUE_LABELS[q]}
              <span className="count">{counts ? counts[q] : '·'}</span>
            </button>
          ))}
        </div>
        <input
          className="input search"
          type="search"
          placeholder="Search name, phone, address or #number"
          aria-label="Search orders"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <a className="btn btn--sm" href={`/api/orders/export.csv?queue=${queue}${urlQ ? `&q=${encodeURIComponent(urlQ)}` : ''}`}>
          Export CSV
        </a>
      </div>

      {query.isError ? <ErrorAlert error={query.error} onRetry={() => void query.refetch()} /> : null}

      <section className="orders-grid" aria-busy={query.isFetching} aria-label={`${total} orders`}>
        {query.isPending ? [0, 1, 2].map((i) => <div key={i} className="skeleton" />) : null}
        {orders.map((o) => (
          <OrderCard key={o.id} order={o} />
        ))}
      </section>
      {query.isSuccess && orders.length === 0 ? (
        <div className="empty">{urlQ ? 'No orders match your search.' : 'No orders in this queue.'}</div>
      ) : null}
      {query.hasNextPage ? (
        <div style={{ textAlign: 'center', marginTop: 16 }}>
          <button type="button" className="btn" onClick={() => void query.fetchNextPage()} disabled={query.isFetchingNextPage}>
            {query.isFetchingNextPage ? 'Loading…' : `Show more (${total - orders.length} left)`}
          </button>
        </div>
      ) : null}
    </main>
  );
}

function OrderCard({ order: o }: { order: OrderSummary }) {
  return (
    <Link to={`/orders/${o.id}`} className="card order-card">
      <div className="order-card__top">
        <div>
          <h3>{o.clientName}</h3>
          <p className="sub">Order #{o.number}</p>
        </div>
        <StatusBadge status={o.status} />
      </div>
      <p className="address">{o.address}</p>
      <div className="metrics">
        <div className="metric">
          <span>Items</span>
          <strong>{o.itemLines}</strong>
        </div>
        <div className="metric">
          <span>Packages</span>
          <strong>{o.packages}</strong>
        </div>
        <div className="metric">
          <span>Extra fee</span>
          <strong>{formatILS(o.extraFee)}</strong>
        </div>
      </div>
      {o.importStatus !== 'ok' || o.stockIssueCount > 0 || o.deliveryDate || o.requestedDate ? (
        <div className="flags">
          {o.deliveryDate ? <span className="chip chip--ok">Shopping {formatDate(o.deliveryDate)}</span> : null}
          {!o.deliveryDate && o.requestedDate ? <span className="chip">Asked for {formatDate(o.requestedDate)}</span> : null}
          {o.importStatus === 'failed' ? <span className="chip chip--danger">Import failed</span> : null}
          {o.importStatus === 'pending' ? <span className="chip chip--warn">Import pending</span> : null}
          {o.importStatus === 'partial' ? <span className="chip chip--warn">Some items not found</span> : null}
          {o.stockIssueCount > 0 ? <span className="chip chip--out">{o.stockIssueCount} stock issue(s)</span> : null}
        </div>
      ) : null}
      <div className="order-card__foot">
        <span>{formatDateTime(o.createdAt)}</span>
        <strong>
          {formatILS(o.total)}
          {!o.totalFinal ? <span className="chip chip--warn" style={{ marginInlineStart: 6, verticalAlign: 'middle' }}>pending</span> : null}
        </strong>
      </div>
    </Link>
  );
}
