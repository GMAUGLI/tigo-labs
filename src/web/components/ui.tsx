import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { NavLink, Link, useLocation } from 'react-router-dom';
import { useAuth } from '../auth';
import { STATUS_LABELS, type OrderStatus } from '../../shared/status';
import type { StockStatus } from '../../shared/types';

export function StatusBadge({ status }: { status: OrderStatus }) {
  return <span className={`badge badge--${status.toLowerCase()}`}>{STATUS_LABELS[status]}</span>;
}

const STOCK_LABEL: Record<StockStatus, string> = { OK: 'In stock', LOW: 'Not enough', OUT: 'Out of stock', UNKNOWN: 'Unknown' };
export function StockChip({ status, stock }: { status: StockStatus; stock: number | null }) {
  return (
    <span className={`chip chip--${status.toLowerCase()}`}>
      {STOCK_LABEL[status]}
      {stock !== null ? ` · ${stock}` : ''}
    </span>
  );
}

export function AppLayout({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const location = useLocation();
  const isOrders = location.pathname === '/orders' || (location.pathname.startsWith('/orders/') && location.pathname !== '/orders/new');
  return (
    <>
      <header className="app-header">
        <Link to="/orders" className="brand" aria-label="TIGO Labs home">
          <span className="brand__mark" aria-hidden="true">T</span>
          <span className="brand__text">
            <small>The IKEA Guy</small>
            <strong>TIGO Labs</strong>
          </span>
        </Link>
        <nav className="top-nav" aria-label="Main">
          <NavLink to="/orders" className={() => (isOrders ? 'active' : '')}>Orders</NavLink>
          <NavLink to="/orders/new">New order</NavLink>
          {user?.role === 'admin' ? <NavLink to="/settings">Settings</NavLink> : null}
        </nav>
        <span className="app-header__spacer" />
        <Link to="/account" className="user-chip" title="Account and password">
          {user?.name}
        </Link>
        <button type="button" className="btn btn--sm" onClick={() => void logout()}>
          Log out
        </button>
      </header>
      {children}
      <nav className="bottom-nav" aria-label="Main" style={{ gridTemplateColumns: `repeat(${user?.role === 'admin' ? 4 : 3}, 1fr)` }}>
        <NavLink to="/orders?queue=work" className={() => (location.search.includes('queue=work') ? 'active' : '')}>
          <span className="icon" aria-hidden="true">✓</span>Work
        </NavLink>
        <NavLink to="/orders" className={() => (isOrders && !location.search.includes('queue=work') ? 'active' : '')} end>
          <span className="icon" aria-hidden="true">≡</span>Orders
        </NavLink>
        <NavLink to="/orders/new">
          <span className="icon" aria-hidden="true">＋</span>New
        </NavLink>
        {user?.role === 'admin' ? (
          <NavLink to="/settings">
            <span className="icon" aria-hidden="true">⚙</span>Settings
          </NavLink>
        ) : null}
      </nav>
    </>
  );
}

// ---------- toasts ----------
interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error';
}
const ToastContext = createContext<(text: string, kind?: Toast['kind']) => void>(() => undefined);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((text: string, kind: Toast['kind'] = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-2), { id, text, kind }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 6000 : 3000);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="toast-region" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast${t.kind === 'error' ? ' toast--error' : ''}`}>
            {t.text}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
export const useToast = () => useContext(ToastContext);

// ---------- modal (native <dialog>: focus trap, Escape and backdrop handled by the browser) ----------
export function Modal({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className="modal"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose(); // click on the backdrop only
      }}
      aria-labelledby="modal-title"
    >
      <div className="modal__body">
        <h2 id="modal-title">{title}</h2>
        {children}
      </div>
    </dialog>
  );
}

export function Field({
  label,
  error,
  hint,
  children,
  htmlFor,
}: {
  label: string;
  error?: string | null;
  hint?: string;
  children: ReactNode;
  htmlFor?: string;
}) {
  return (
    <div className="field">
      <label htmlFor={htmlFor}>{label}</label>
      {children}
      {hint && !error ? <span className="hint">{hint}</span> : null}
      {error ? (
        <span className="error" role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}

export function ErrorAlert({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const message = error instanceof Error ? error.message : 'Something went wrong';
  return (
    <div className="alert alert--danger" role="alert">
      <p>{message}</p>
      {onRetry ? (
        <button type="button" className="btn btn--sm" onClick={onRetry}>
          Try again
        </button>
      ) : null}
    </div>
  );
}
