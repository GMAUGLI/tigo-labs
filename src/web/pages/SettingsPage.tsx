import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../api';
import { useAuth } from '../auth';
import { ErrorAlert, Field, Modal, useToast } from '../components/ui';
import { agorotToShekels, formatILS, parseShekelInput } from '../../shared/money';
import { formatDateTime } from '../../shared/message';
import type { AppSettings, StoreInfo, UserRole } from '../../shared/types';

interface UserRow {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  isActive: boolean;
  lastLoginAt: string | null;
}

export function SettingsPage() {
  const { user } = useAuth();
  if (user?.role !== 'admin') {
    return (
      <main className="page">
        <div className="alert alert--warn">
          <p>Only administrators can change settings.</p>
        </div>
      </main>
    );
  }
  return (
    <main className="page" style={{ maxWidth: 860 }}>
      <div className="page-head">
        <div>
          <p className="eyebrow">Administration</p>
          <h1>Settings</h1>
        </div>
      </div>
      <div className="stack">
        <PricingSettings />
        <Users />
      </div>
    </main>
  );
}

function PricingSettings() {
  const qc = useQueryClient();
  const toast = useToast();
  const query = useQuery({ queryKey: ['settings'], queryFn: () => api<{ settings: AppSettings; stores: StoreInfo[] }>('/api/settings') });
  const [form, setForm] = useState<Record<string, string> | null>(null);
  const [intake, setIntake] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const s = query.data?.settings;
    if (!s) return;
    setForm({
      serviceFeeDefault: String(agorotToShekels(s.serviceFeeDefault)),
      freeItemLines: String(s.freeItemLines),
      extraItemFee: String(agorotToShekels(s.extraItemFee)),
      roundingStep: String(agorotToShekels(s.roundingStep)),
      stairFeeFirstFloor: String(agorotToShekels(s.stairFeeFirstFloor)),
      stairFeePerExtraFloor: String(agorotToShekels(s.stairFeePerExtraFloor)),
      maxPackageSideCm: String(s.maxPackageSideCm),
      defaultStoreId: s.defaultStoreId,
      deliveryTimeText: s.deliveryTimeText,
      businessName: s.businessName,
    });
    setIntake(s.intakeEnabled);
  }, [query.data]);

  const save = useMutation({
    mutationFn: (s: AppSettings) => api<{ settings: AppSettings }>('/api/settings', { method: 'PUT', body: s }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['settings'] });
      toast('Settings saved. New orders use the new rules; existing orders keep theirs.');
    },
    onError: (err) => setError(errorMessage(err)),
  });

  if (query.isError) return <ErrorAlert error={query.error} onRetry={() => void query.refetch()} />;
  if (!form || !query.data) return <div className="skeleton" />;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    try {
      const free = Number(form.freeItemLines);
      if (!Number.isInteger(free) || free < 0) throw new RangeError('Free item lines must be a whole number');
      save.mutate({
        serviceFeeDefault: parseShekelInput(form.serviceFeeDefault ?? '') ?? 0,
        freeItemLines: free,
        extraItemFee: parseShekelInput(form.extraItemFee ?? '') ?? 0,
        roundingStep: parseShekelInput(form.roundingStep ?? '') ?? 0,
        stairFeeFirstFloor: parseShekelInput(form.stairFeeFirstFloor ?? '') ?? 0,
        stairFeePerExtraFloor: parseShekelInput(form.stairFeePerExtraFloor ?? '') ?? 0,
        maxPackageSideCm: Number(form.maxPackageSideCm),
        defaultStoreId: form.defaultStoreId!,
        deliveryTimeText: form.deliveryTimeText!,
        businessName: form.businessName!,
        intakeEnabled: intake,
      });
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }
  const set = (k: string) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  return (
    <form className="card card__body" onSubmit={submit}>
      <h2 style={{ fontSize: 18, marginBottom: 12 }}>Pricing & business rules</h2>
      <div className="grid-2">
        <Field label="Service / delivery fee, ₪" htmlFor="s-fee">
          <input id="s-fee" className="input" inputMode="decimal" value={form.serviceFeeDefault} onChange={set('serviceFeeDefault')} />
        </Field>
        <Field label="Free list lines" htmlFor="s-free" hint="Lines above this number pay the extra fee">
          <input id="s-free" className="input" inputMode="numeric" value={form.freeItemLines} onChange={set('freeItemLines')} />
        </Field>
        <Field label="Extra fee per line, ₪" htmlFor="s-extra">
          <input id="s-extra" className="input" inputMode="decimal" value={form.extraItemFee} onChange={set('extraItemFee')} />
        </Field>
        <Field label="Round-up suggestion step, ₪" htmlFor="s-round" hint="0 disables the suggestion">
          <input id="s-round" className="input" inputMode="decimal" value={form.roundingStep} onChange={set('roundingStep')} />
        </Field>
        <Field label="Stairs, 1st floor without elevator, ₪" htmlFor="s-stair1">
          <input id="s-stair1" className="input" inputMode="decimal" value={form.stairFeeFirstFloor} onChange={set('stairFeeFirstFloor')} />
        </Field>
        <Field label="Stairs, each further floor, ₪" htmlFor="s-stairN" hint="10th floor or higher / basement: decided per order">
          <input id="s-stairN" className="input" inputMode="decimal" value={form.stairFeePerExtraFloor} onChange={set('stairFeePerExtraFloor')} />
        </Field>
        <Field label="Max package side, cm" htmlFor="s-side" hint="Longer packages are flagged: check that they fit the vehicle">
          <input id="s-side" className="input" inputMode="numeric" value={form.maxPackageSideCm} onChange={set('maxPackageSideCm')} />
        </Field>
        <Field label="Default IKEA store" htmlFor="s-store">
          <select id="s-store" className="input" value={form.defaultStoreId} onChange={set('defaultStoreId')}>
            {query.data.stores.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.nameHe})
              </option>
            ))}
          </select>
        </Field>
        <Field label="Delivery time (client message)" htmlFor="s-time">
          <input id="s-time" className="input" value={form.deliveryTimeText} onChange={set('deliveryTimeText')} maxLength={60} />
        </Field>
        <Field label="Business name" htmlFor="s-biz">
          <input id="s-biz" className="input" value={form.businessName} onChange={set('businessName')} maxLength={60} />
        </Field>
      </div>
      <label className="checkbox" style={{ marginBottom: 14 }}>
        <input type="checkbox" checked={intake} onChange={(e) => setIntake(e.target.checked)} />
        Accept orders from the public form (<a href="/order" target="_blank" rel="noreferrer">/order</a>)
      </label>
      <p className="hint" style={{ color: 'var(--muted)', fontSize: 13 }}>
        Example: 14 lines → extra fee {formatILS(Math.max(0, 14 - Number(form.freeItemLines || 0)) * (parseSafe(form.extraItemFee) ?? 0))}
      </p>
      {error ? <div className="alert alert--danger" style={{ marginBottom: 12 }}><p>{error}</p></div> : null}
      <button type="submit" className="btn btn--primary" disabled={save.isPending}>
        Save settings
      </button>
    </form>
  );
}

function parseSafe(v: string | undefined) {
  try {
    return parseShekelInput(v ?? '');
  } catch {
    return null;
  }
}

function Users() {
  const qc = useQueryClient();
  const toast = useToast();
  const { user: me } = useAuth();
  const query = useQuery({ queryKey: ['users'], queryFn: () => api<{ users: UserRow[] }>('/api/users') });
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ email: '', name: '', role: 'operator' as UserRole, password: '' });
  const create = useMutation({
    mutationFn: () => api('/api/users', { method: 'POST', body: form }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['users'] });
      setCreating(false);
      setForm({ email: '', name: '', role: 'operator', password: '' });
      toast('User created');
    },
  });
  const update = useMutation({
    mutationFn: (v: { id: string; patch: Record<string, unknown> }) => api(`/api/users/${v.id}`, { method: 'PATCH', body: v.patch }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['users'] }),
    onError: (err) => toast(errorMessage(err), 'error'),
  });
  return (
    <section className="card card__body">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
        <h2 style={{ fontSize: 18 }}>Users</h2>
        <button type="button" className="btn btn--sm" onClick={() => setCreating(true)}>
          + Add user
        </button>
      </div>
      {query.isError ? <ErrorAlert error={query.error} /> : null}
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Name</th>
              <th>E-mail</th>
              <th>Role</th>
              <th>Last sign-in</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {query.data?.users.map((u) => (
              <tr key={u.id} style={{ opacity: u.isActive ? 1 : 0.5 }}>
                <td>{u.name}</td>
                <td>{u.email}</td>
                <td>{u.role}</td>
                <td>{u.lastLoginAt ? formatDateTime(u.lastLoginAt) : '—'}</td>
                <td>
                  {u.id !== me?.id ? (
                    <button type="button" className="btn btn--sm" onClick={() => update.mutate({ id: u.id, patch: { isActive: !u.isActive } })}>
                      {u.isActive ? 'Deactivate' : 'Activate'}
                    </button>
                  ) : (
                    <span className="chip">you</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Modal open={creating} onClose={() => setCreating(false)} title="Add user">
        <form
          style={{ padding: 0 }}
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <Field label="Name" htmlFor="u-name">
            <input id="u-name" className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
          </Field>
          <Field label="E-mail" htmlFor="u-email">
            <input id="u-email" className="input" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required />
          </Field>
          <Field label="Role" htmlFor="u-role">
            <select id="u-role" className="input" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as UserRole })}>
              <option value="operator">Operator — works with orders</option>
              <option value="admin">Admin — also settings and users</option>
            </select>
          </Field>
          <Field label="Temporary password" htmlFor="u-pass" hint="At least 12 characters. Share it privately.">
            <input id="u-pass" className="input" type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} minLength={12} required />
          </Field>
          {create.isError ? <ErrorAlert error={create.error} /> : null}
          <div className="btn-row" style={{ marginTop: 12 }}>
            <button type="submit" className="btn btn--primary" disabled={create.isPending}>
              Create
            </button>
            <button type="button" className="btn" onClick={() => setCreating(false)}>
              Cancel
            </button>
          </div>
        </form>
      </Modal>
    </section>
  );
}
