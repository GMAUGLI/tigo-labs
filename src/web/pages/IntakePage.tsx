import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from '../api';
import { parseListReference } from '../../shared/ikea-ref';
import { ELEVATOR_OPTIONS, FLOOR_OPTIONS, type ApartmentFloor, type ElevatorAnswer } from '../../shared/pricing';

type Lang = 'en' | 'ru' | 'he';

const T = {
  en: {
    title: 'Order from IKEA with delivery',
    steps: ['Create a Favourites list on the IKEA Israel website or app', 'Press “Share” and copy the link', 'Paste the link below and add your delivery details'],
    name: 'Full name', phone: 'Phone', email: 'E-mail (optional)', address: 'Delivery address', list: 'IKEA list link', notes: 'Notes (optional)', date: 'Preferred IKEA shopping date (optional)', dateHint: 'We will confirm the final date with you.',
    floor: 'Which floor is the apartment on?', elevator: 'Is there an elevator that reaches your floor?', choose: 'Choose…',
    floors: { '0': 'Ground floor — street level', '1': '1st floor above ground', '2': '2nd floor', '3': '3rd floor', '4': '4th floor', '5': '5th floor', '6': '6th floor', '7': '7th floor', '8': '8th floor', '9': '9th floor', '10+': '10th floor or higher', other: 'Basement / other' } as Record<ApartmentFloor, string>,
    elevators: { yes: 'Yes', no: 'No', unsure: 'Not sure' } as Record<ElevatorAnswer, string>,
    stairsHint: 'Without an elevator, carrying up the stairs is charged separately.',
    submit: 'Send order', sending: 'Checking your list with IKEA…',
    required: 'Required field', contact: 'Enter a phone number or an e-mail',
    thanks: 'Thank you! Your order has been received', ref: 'Order number', next: 'We will contact you soon with the final price and delivery date.', another: 'Send another order',
    closed: 'Online ordering is currently closed. Please contact us directly.',
    errors: { IKEA_LIST_NOT_FOUND: 'IKEA could not find this list. Please check the share link.', LIST_EMPTY: 'This IKEA list is empty.', RATE_LIMITED: 'Too many attempts. Please try again later.', NETWORK: 'No internet connection. Please try again.', INTAKE_CLOSED: 'Online ordering is currently closed.' } as Record<string, string>,
    listHint: 'Looks like https://www.ikea.com/il/he/favourites/lists/share/ABC123/',
    listErrors: { NOT_IKEA: 'The link must point to ikea.com.', WRONG_MARKET: 'Please share a list from IKEA Israel (ikea.com/il).', PRIVATE_LIST: 'This is a private link. In your IKEA list press “Share” and paste that link.', UNRECOGNIZED: 'This is not an IKEA list share link.' } as Record<string, string>,
    privacy: 'Your details are used only to process this order.',
  },
  ru: {
    title: 'Заказ из IKEA с доставкой',
    steps: ['Соберите список «Избранное» на сайте или в приложении IKEA Israel', 'Нажмите «Поделиться» и скопируйте ссылку', 'Вставьте ссылку ниже и укажите данные для доставки'],
    name: 'Имя и фамилия', phone: 'Телефон', email: 'E-mail (необязательно)', address: 'Адрес доставки', list: 'Ссылка на список IKEA', notes: 'Комментарий (необязательно)', date: 'Желаемая дата закупки в IKEA (необязательно)', dateHint: 'Окончательную дату мы согласуем с вами.',
    floor: 'На каком этаже квартира?', elevator: 'Есть ли лифт до вашего этажа?', choose: 'Выберите…',
    floors: { '0': 'На уровне улицы (без лестницы)', '1': '1-й над уровнем улицы', '2': '2-й над уровнем улицы', '3': '3-й над уровнем улицы', '4': '4-й над уровнем улицы', '5': '5-й над уровнем улицы', '6': '6-й над уровнем улицы', '7': '7-й над уровнем улицы', '8': '8-й над уровнем улицы', '9': '9-й над уровнем улицы', '10+': '10-й и выше', other: 'Подвал / другое' } as Record<ApartmentFloor, string>,
    elevators: { yes: 'Да', no: 'Нет', unsure: 'Не знаю' } as Record<ElevatorAnswer, string>,
    stairsHint: 'Без лифта подъём по лестнице оплачивается отдельно.',
    submit: 'Отправить заказ', sending: 'Проверяем список в IKEA…',
    required: 'Обязательное поле', contact: 'Укажите телефон или e-mail',
    thanks: 'Спасибо! Заказ получен', ref: 'Номер заказа', next: 'Мы скоро свяжемся с вами, чтобы подтвердить итоговую стоимость и дату доставки.', another: 'Отправить ещё один заказ',
    closed: 'Приём онлайн-заказов сейчас закрыт. Свяжитесь с нами напрямую.',
    errors: { IKEA_LIST_NOT_FOUND: 'IKEA не нашла этот список. Проверьте ссылку.', LIST_EMPTY: 'Этот список IKEA пуст.', RATE_LIMITED: 'Слишком много попыток. Попробуйте позже.', NETWORK: 'Нет соединения с интернетом. Попробуйте ещё раз.', INTAKE_CLOSED: 'Приём онлайн-заказов сейчас закрыт.' } as Record<string, string>,
    listHint: 'Вид ссылки: https://www.ikea.com/il/he/favourites/lists/share/ABC123/',
    listErrors: { NOT_IKEA: 'Ссылка должна вести на ikea.com.', WRONG_MARKET: 'Нужен список из IKEA Israel (ikea.com/il).', PRIVATE_LIST: 'Это личная ссылка. В списке IKEA нажмите «Поделиться» и вставьте ту ссылку.', UNRECOGNIZED: 'Это не ссылка на список IKEA.' } as Record<string, string>,
    privacy: 'Ваши данные используются только для выполнения этого заказа.',
  },
  he: {
    title: 'הזמנה מאיקאה עם משלוח',
    steps: ['צרו רשימת מועדפים באתר או באפליקציה של איקאה ישראל', 'לחצו על „שיתוף” והעתיקו את הקישור', 'הדביקו את הקישור כאן ומלאו את פרטי המשלוח'],
    name: 'שם מלא', phone: 'טלפון', email: 'אימייל (לא חובה)', address: 'כתובת למשלוח', list: 'קישור לרשימת איקאה', notes: 'הערות (לא חובה)', date: 'תאריך מועדף לקנייה באיקאה (לא חובה)', dateHint: 'את התאריך הסופי נתאם איתכם.',
    floor: 'באיזו קומה הדירה?', elevator: 'האם יש מעלית שמגיעה לקומה שלכם?', choose: 'בחרו…',
    floors: { '0': 'קומת קרקע (גובה הרחוב)', '1': 'קומה 1', '2': 'קומה 2', '3': 'קומה 3', '4': 'קומה 4', '5': 'קומה 5', '6': 'קומה 6', '7': 'קומה 7', '8': 'קומה 8', '9': 'קומה 9', '10+': 'קומה 10 ומעלה', other: 'מרתף / אחר' } as Record<ApartmentFloor, string>,
    elevators: { yes: 'כן', no: 'לא', unsure: 'לא בטוח/ה' } as Record<ElevatorAnswer, string>,
    stairsHint: 'ללא מעלית, סחיבה במדרגות מתומחרת בנפרד.',
    submit: 'שליחת הזמנה', sending: 'בודקים את הרשימה באיקאה…',
    required: 'שדה חובה', contact: 'נא להזין טלפון או אימייל',
    thanks: 'תודה! ההזמנה התקבלה', ref: 'מספר הזמנה', next: 'ניצור איתכם קשר בהקדם עם המחיר הסופי ומועד המשלוח.', another: 'שליחת הזמנה נוספת',
    closed: 'ההזמנות המקוונות סגורות כרגע. אפשר לפנות אלינו ישירות.',
    errors: { IKEA_LIST_NOT_FOUND: 'איקאה לא מצאה את הרשימה. נא לבדוק את הקישור.', LIST_EMPTY: 'רשימת איקאה ריקה.', RATE_LIMITED: 'יותר מדי ניסיונות. נסו שוב מאוחר יותר.', NETWORK: 'אין חיבור לאינטרנט. נסו שוב.', INTAKE_CLOSED: 'ההזמנות המקוונות סגורות כרגע.' } as Record<string, string>,
    listHint: 'לדוגמה: https://www.ikea.com/il/he/favourites/lists/share/ABC123/',
    listErrors: { NOT_IKEA: 'הקישור חייב להוביל ל-ikea.com.', WRONG_MARKET: 'נא לשתף רשימה מאיקאה ישראל (ikea.com/il).', PRIVATE_LIST: 'זה קישור פרטי. ברשימת איקאה לחצו על „שיתוף” והדביקו את הקישור הזה.', UNRECOGNIZED: 'זה לא קישור לשיתוף רשימת איקאה.' } as Record<string, string>,
    privacy: 'הפרטים שלכם משמשים רק לטיפול בהזמנה זו.',
  },
};

function initialLang(): Lang {
  try {
    const saved = localStorage.getItem('tigo-lang');
    if (saved === 'en' || saved === 'ru' || saved === 'he') return saved;
  } catch {
    /* storage unavailable */
  }
  const nav = navigator.language.slice(0, 2);
  return nav === 'he' || nav === 'ru' ? nav : 'en';
}

export function IntakePage() {
  const [lang, setLang] = useState<Lang>(initialLang);
  const t = T[lang];
  const cfg = useQuery({ queryKey: ['public-config'], queryFn: () => api<{ intakeEnabled: boolean; businessName: string; storeName: string }>('/api/public/config') });
  const [form, setForm] = useState({ clientName: '', phone: '', email: '', address: '', listUrl: '', notes: '', requestedDate: '', apartmentFloor: '', elevator: '', website: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<number | null>(null);
  const [key, setKey] = useState(() => crypto.randomUUID());

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'he' ? 'rtl' : 'ltr';
    try {
      localStorage.setItem('tigo-lang', lang);
    } catch {
      /* ignore */
    }
    return () => {
      document.documentElement.dir = 'ltr';
      document.documentElement.lang = 'en';
    };
  }, [lang]);

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  const listError = useMemo(() => (errors.listUrl ? errors.listUrl : null), [errors]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!form.clientName.trim()) errs.clientName = t.required;
    if (!form.address.trim()) errs.address = t.required;
    if (!form.phone.trim() && !form.email.trim()) errs.phone = t.contact;
    const ref = parseListReference(form.listUrl);
    if (!ref.ok) errs.listUrl = ref.error === 'EMPTY' ? t.required : (t.listErrors[ref.error] ?? ref.message);
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setBusy(true);
    try {
      const r = await api<{ reference: number }>('/api/public/orders', {
        method: 'POST',
        body: { ...form, phone: form.phone || null, email: form.email || null, notes: form.notes || null, requestedDate: form.requestedDate || null, apartmentFloor: form.apartmentFloor || null, elevator: form.elevator || null, website: form.website || undefined, idempotencyKey: key },
      });
      setDone(r.reference);
      setKey(crypto.randomUUID());
    } catch (err) {
      const code = err instanceof ApiError ? err.code : 'NETWORK';
      const field = err instanceof ApiError ? err.field : undefined;
      const message = t.errors[code] ?? (err as Error).message;
      setErrors({ [field === 'listUrl' ? 'listUrl' : field && field in form ? field : 'form']: message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="public-shell">
      <header>
        <span className="brand__mark" aria-hidden="true">T</span>
        <strong>{cfg.data?.businessName ?? 'The IKEA Guy'}</strong>
        <div className="lang-switch" role="group" aria-label="Language">
          {(['en', 'ru', 'he'] as Lang[]).map((l) => (
            <button key={l} type="button" aria-pressed={lang === l} onClick={() => setLang(l)}>
              {l === 'en' ? 'EN' : l === 'ru' ? 'RU' : 'עב'}
            </button>
          ))}
        </div>
      </header>

      {done !== null ? (
        <section className="card card__body" aria-live="polite">
          <h1 style={{ fontSize: 24, marginBottom: 8 }}>{t.thanks}</h1>
          <p>
            {t.ref}: <strong style={{ fontSize: 22 }}>#{done}</strong>
          </p>
          <p>{t.next}</p>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setDone(null);
              setForm({ clientName: '', phone: '', email: '', address: '', listUrl: '', notes: '', requestedDate: '', apartmentFloor: '', elevator: '', website: '' });
            }}
          >
            {t.another}
          </button>
        </section>
      ) : cfg.data && !cfg.data.intakeEnabled ? (
        <div className="alert alert--warn">
          <p>{t.closed}</p>
        </div>
      ) : (
        <form className="card card__body" onSubmit={submit} noValidate>
          <h1 style={{ fontSize: 24, marginBottom: 10 }}>{t.title}</h1>
          <ol className="steps">
            {t.steps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
          <div className="field">
            <label htmlFor="i-list">{t.list}</label>
            <input id="i-list" className="input" dir="ltr" inputMode="url" value={form.listUrl} onChange={set('listUrl')} aria-invalid={!!listError} placeholder="https://www.ikea.com/il/he/favourites/lists/share/…" />
            {listError ? <span className="error" role="alert">{listError}</span> : <span className="hint">{t.listHint}</span>}
          </div>
          <div className="field">
            <label htmlFor="i-name">{t.name}</label>
            <input id="i-name" className="input" autoComplete="name" value={form.clientName} onChange={set('clientName')} maxLength={120} aria-invalid={!!errors.clientName} />
            {errors.clientName ? <span className="error">{errors.clientName}</span> : null}
          </div>
          <div className="grid-2">
            <div className="field">
              <label htmlFor="i-phone">{t.phone}</label>
              <input id="i-phone" className="input" dir="ltr" type="tel" autoComplete="tel" value={form.phone} onChange={set('phone')} maxLength={40} aria-invalid={!!errors.phone} />
              {errors.phone ? <span className="error">{errors.phone}</span> : null}
            </div>
            <div className="field">
              <label htmlFor="i-email">{t.email}</label>
              <input id="i-email" className="input" dir="ltr" type="email" autoComplete="email" value={form.email} onChange={set('email')} maxLength={200} />
              {errors.email ? <span className="error">{errors.email}</span> : null}
            </div>
          </div>
          <div className="field">
            <label htmlFor="i-address">{t.address}</label>
            <textarea id="i-address" className="input" autoComplete="street-address" value={form.address} onChange={set('address')} maxLength={300} aria-invalid={!!errors.address} />
            {errors.address ? <span className="error">{errors.address}</span> : null}
          </div>
          <div className="grid-2">
            <div className="field">
              <label htmlFor="i-floor">{t.floor}</label>
              <select id="i-floor" className="input" value={form.apartmentFloor} onChange={set('apartmentFloor')}>
                <option value="">{t.choose}</option>
                {FLOOR_OPTIONS.map((f) => (
                  <option key={f} value={f}>
                    {t.floors[f]}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="i-elevator">{t.elevator}</label>
              <select id="i-elevator" className="input" value={form.elevator} onChange={set('elevator')}>
                <option value="">{t.choose}</option>
                {ELEVATOR_OPTIONS.map((v) => (
                  <option key={v} value={v}>
                    {t.elevators[v]}
                  </option>
                ))}
              </select>
              <span className="hint">{t.stairsHint}</span>
            </div>
          </div>
          <div className="field">
            <label htmlFor="i-date">{t.date}</label>
            <input id="i-date" className="input" type="date" min={new Date().toISOString().slice(0, 10)} value={form.requestedDate} onChange={set('requestedDate')} />
            {errors.requestedDate ? <span className="error">{errors.requestedDate}</span> : <span className="hint">{t.dateHint}</span>}
          </div>
          <div className="field">
            <label htmlFor="i-notes">{t.notes}</label>
            <textarea id="i-notes" className="input" value={form.notes} onChange={set('notes')} maxLength={2000} />
          </div>
          <div className="hp" aria-hidden="true">
            <label htmlFor="i-website">Website</label>
            <input id="i-website" tabIndex={-1} autoComplete="off" value={form.website} onChange={set('website')} />
          </div>
          {errors.form ? (
            <div className="alert alert--danger" role="alert" style={{ marginBottom: 12 }}>
              <p>{errors.form}</p>
            </div>
          ) : null}
          <button type="submit" className="btn btn--primary btn--block" disabled={busy}>
            {busy ? t.sending : t.submit}
          </button>
          <p className="hint" style={{ color: 'var(--muted)', fontSize: 12, marginBottom: 0 }}>
            {t.privacy}
          </p>
        </form>
      )}
    </div>
  );
}
