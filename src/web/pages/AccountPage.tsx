import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../api';
import { useAuth } from '../auth';
import { Field, useToast } from '../components/ui';

export function AccountPage() {
  const { user, logout } = useAuth();
  const toast = useToast();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!current) errs.currentPassword = 'Enter your current password';
    if (next.length < 12) errs.newPassword = 'At least 12 characters';
    else if (next !== repeat) errs.repeat = 'The passwords do not match';
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setBusy(true);
    try {
      await api('/api/auth/password', { method: 'POST', body: { currentPassword: current, newPassword: next } });
      setCurrent('');
      setNext('');
      setRepeat('');
      toast('Password changed. Other devices were signed out.');
    } catch (err) {
      const field = err instanceof ApiError ? err.field : undefined;
      setErrors({ [field ?? 'form']: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="page" style={{ maxWidth: 560 }}>
      <div className="page-head">
        <div>
          <p className="eyebrow">Account</p>
          <h1>{user?.name}</h1>
        </div>
      </div>
      <form className="card card__body" onSubmit={submit} noValidate>
        <p style={{ marginTop: 0, color: 'var(--muted)' }}>
          Signed in as <strong>{user?.email}</strong> ({user?.role})
        </p>
        <h2 style={{ fontSize: 18, margin: '8px 0 12px' }}>Change password</h2>
        <Field label="Current password" htmlFor="a-current" error={errors.currentPassword}>
          <input id="a-current" className="input" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </Field>
        <Field label="New password" htmlFor="a-new" error={errors.newPassword} hint="At least 12 characters">
          <input id="a-new" className="input" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
        </Field>
        <Field label="Repeat new password" htmlFor="a-repeat" error={errors.repeat}>
          <input id="a-repeat" className="input" type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} />
        </Field>
        {errors.form ? (
          <div className="alert alert--danger" role="alert" style={{ marginBottom: 12 }}>
            <p>{errors.form}</p>
          </div>
        ) : null}
        <div className="btn-row">
          <button type="submit" className="btn btn--primary" disabled={busy}>
            {busy ? 'Saving…' : 'Change password'}
          </button>
          <button type="button" className="btn" onClick={() => void logout()}>
            Log out
          </button>
        </div>
      </form>
    </main>
  );
}
