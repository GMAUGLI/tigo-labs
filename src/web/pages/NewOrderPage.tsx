import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../api';
import { Field, useToast } from '../components/ui';
import { parseItemLines, parseListReference } from '../../shared/ikea-ref';
import { ELEVATOR_OPTIONS, FLOOR_OPTIONS } from '../../shared/pricing';
import { ELEVATOR_LABELS, FLOOR_LABELS } from '../labels';

type SourceType = 'list' | 'items' | 'none';

export function NewOrderPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const [form, setForm] = useState({ clientName: '', phone: '', email: '', address: '', customerNotes: '', listUrl: '', items: '', apartmentFloor: '', elevator: '' });
  const [sourceType, setSourceType] = useState<SourceType>('list');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  const create = useMutation({
    mutationFn: (body: unknown) => api<{ id: string; number: number; importStatus: string; importError: string | null }>('/api/orders', { method: 'POST', body }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['orders'] });
      if (r.importStatus === 'failed') toast(`Order #${r.number} saved, but IKEA import failed: ${r.importError}`, 'error');
      else toast(`Order #${r.number} created`);
      navigate(`/orders/${r.id}`);
    },
    onError: (err) => {
      const field = err instanceof ApiError ? err.field : undefined;
      const key = field === 'listUrl' ? 'listUrl' : field === 'items' ? 'items' : field && field in form ? field : 'form';
      setErrors({ [key]: (err as Error).message });
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!form.clientName.trim()) errs.clientName = 'Client name is required';
    if (!form.address.trim()) errs.address = 'Address is required';
    if (!form.phone.trim() && !form.email.trim()) errs.phone = 'Phone or e-mail is required';
    if (sourceType === 'list') {
      const ref = parseListReference(form.listUrl);
      if (!ref.ok) errs.listUrl = ref.message;
    }
    if (sourceType === 'items') {
      const parsed = parseItemLines(form.items);
      if (parsed.errors.length) errs.items = parsed.errors.join(' ');
      else if (!parsed.lines.length) errs.items = 'Add at least one article number';
    }
    setErrors(errs);
    if (Object.keys(errs).length) return;
    create.mutate({
      clientName: form.clientName,
      phone: form.phone || null,
      email: form.email || null,
      address: form.address,
      customerNotes: form.customerNotes || null,
      apartmentFloor: form.apartmentFloor || null,
      elevator: form.elevator || null,
      source:
        sourceType === 'list' ? { type: 'list', url: form.listUrl } : sourceType === 'items' ? { type: 'items', text: form.items } : { type: 'none' },
    });
  }

  return (
    <main className="page" style={{ maxWidth: 760 }}>
      <div className="page-head">
        <div>
          <p className="eyebrow">Operator</p>
          <h1>New order</h1>
        </div>
      </div>
      <form className="card card__body" onSubmit={submit} noValidate>
        <Field label="Client name" htmlFor="n-name" error={errors.clientName}>
          <input id="n-name" className="input" value={form.clientName} onChange={set('clientName')} maxLength={120} aria-invalid={!!errors.clientName} />
        </Field>
        <div className="grid-2">
          <Field label="Phone" htmlFor="n-phone" error={errors.phone} hint="Israeli numbers like 050-123-4567 work with WhatsApp">
            <input id="n-phone" className="input" type="tel" value={form.phone} onChange={set('phone')} maxLength={40} aria-invalid={!!errors.phone} />
          </Field>
          <Field label="E-mail (optional)" htmlFor="n-email" error={errors.email}>
            <input id="n-email" className="input" type="email" value={form.email} onChange={set('email')} maxLength={200} />
          </Field>
        </div>
        <Field label="Delivery address" htmlFor="n-address" error={errors.address}>
          <textarea id="n-address" className="input" value={form.address} onChange={set('address')} maxLength={300} aria-invalid={!!errors.address} />
        </Field>

        <div className="grid-2">
          <Field label="Floor" htmlFor="n-floor">
            <select id="n-floor" className="input" value={form.apartmentFloor} onChange={set('apartmentFloor')}>
              <option value="">Unknown — decide the stair fee later</option>
              {FLOOR_OPTIONS.map((f) => (
                <option key={f} value={f}>
                  {FLOOR_LABELS[f]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Elevator to that floor" htmlFor="n-elevator">
            <select id="n-elevator" className="input" value={form.elevator} onChange={set('elevator')}>
              <option value="">Unknown</option>
              {ELEVATOR_OPTIONS.map((v) => (
                <option key={v} value={v}>
                  {ELEVATOR_LABELS[v]}
                </option>
              ))}
            </select>
          </Field>
        </div>

        <div className="field">
          <span className="label">Items come from</span>
          <div className="segmented" role="group" aria-label="Item source">
            {(
              [
                ['list', 'IKEA share link'],
                ['items', 'Article numbers'],
                ['none', 'Add later'],
              ] as [SourceType, string][]
            ).map(([k, label]) => (
              <button key={k} type="button" aria-pressed={sourceType === k} onClick={() => setSourceType(k)}>
                {label}
              </button>
            ))}
          </div>
        </div>
        {sourceType === 'list' ? (
          <Field label="IKEA favourites share link" htmlFor="n-list" error={errors.listUrl} hint="The client presses Share in their IKEA list and sends the link">
            <input id="n-list" className="input" value={form.listUrl} onChange={set('listUrl')} placeholder="https://www.ikea.com/il/he/favourites/lists/share/ABC123/" aria-invalid={!!errors.listUrl} />
          </Field>
        ) : null}
        {sourceType === 'items' ? (
          <Field label="Article numbers" htmlFor="n-items" error={errors.items} hint="One per line with quantity, e.g. 202.074.10 x4">
            <textarea id="n-items" className="input" rows={6} value={form.items} onChange={set('items')} placeholder={'202.074.10 x4\n002.145.05 x4\ns595.527.87'} aria-invalid={!!errors.items} />
          </Field>
        ) : null}
        <Field label="Client notes (optional)" htmlFor="n-notes">
          <textarea id="n-notes" className="input" value={form.customerNotes} onChange={set('customerNotes')} maxLength={2000} />
        </Field>
        {errors.form ? (
          <div className="alert alert--danger" role="alert" style={{ marginBottom: 12 }}>
            <p>{errors.form}</p>
          </div>
        ) : null}
        <button type="submit" className="btn btn--primary btn--block" disabled={create.isPending}>
          {create.isPending ? 'Creating and loading from IKEA…' : 'Create order'}
        </button>
      </form>
    </main>
  );
}
