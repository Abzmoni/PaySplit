import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode, type InputHTMLAttributes, type SelectHTMLAttributes, type ButtonHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { ApiError } from '../api/client';
import { EXEC_LABEL, KYC_LABEL, titleCase } from '../lib/format';

// ---------------------------------------------------------------- buttons

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger' | 'on-dark'; size?: 'sm'; loading?: boolean; block?: boolean };
export function Button({ variant = 'primary', size, loading, block, className = '', children, disabled, ...rest }: BtnProps) {
  return (
    <button className={`btn btn-${variant} ${size === 'sm' ? 'btn-sm' : ''} ${block ? 'btn-block' : ''} ${className}`} disabled={disabled || loading} aria-busy={loading || undefined} {...rest}>
      {loading && <span className="spinner" aria-hidden />}
      {children}
    </button>
  );
}

// ---------------------------------------------------------------- form fields

interface FieldProps {
  label: string;
  hint?: ReactNode;
  error?: string | null;
  required?: boolean;
  children: (id: string, describedBy: string | undefined, invalid: boolean) => ReactNode;
}
export function Field({ label, hint, error, required, children }: FieldProps) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errId = error ? `${id}-err` : undefined;
  const describedBy = [hintId, errId].filter(Boolean).join(' ') || undefined;
  return (
    <div className="field">
      <label htmlFor={id}>
        {label}
        {required && <span className="req" aria-hidden>*</span>}
      </label>
      {children(id, describedBy, Boolean(error))}
      {hint && !error && <span id={hintId} className="hint">{hint}</span>}
      {error && <span id={errId} className="error" role="alert">{error}</span>}
    </div>
  );
}

type InputProps = InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: ReactNode; error?: string | null; prefix?: string; suffix?: string };
export function TextField({ label, hint, error, required, prefix, suffix, className = '', ...rest }: InputProps) {
  return (
    <Field label={label} hint={hint} error={error} required={required}>
      {(id, describedBy, invalid) => (
        <div className="input-group">
          {prefix && <span className="prefix" aria-hidden>{prefix}</span>}
          <input id={id} className={`input ${prefix ? 'has-prefix' : ''} ${suffix ? 'has-suffix' : ''} ${className}`} aria-describedby={describedBy} aria-invalid={invalid || undefined} required={required} {...rest} />
          {suffix && <span className="suffix" aria-hidden>{suffix}</span>}
        </div>
      )}
    </Field>
  );
}

type SelectProps = SelectHTMLAttributes<HTMLSelectElement> & { label: string; hint?: ReactNode; error?: string | null; options: { value: string; label: string }[]; placeholder?: string };
export function SelectField({ label, hint, error, required, options, placeholder, ...rest }: SelectProps) {
  return (
    <Field label={label} hint={hint} error={error} required={required}>
      {(id, describedBy, invalid) => (
        <select id={id} className="select" aria-describedby={describedBy} aria-invalid={invalid || undefined} required={required} {...rest}>
          {placeholder && <option value="">{placeholder}</option>}
          {options.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
      )}
    </Field>
  );
}

/** Maps API validation errors onto form fields. */
export function fieldErrors(err: unknown): Record<string, string> {
  if (!(err instanceof ApiError) || !err.fields) return {};
  return Object.fromEntries(err.fields.map((f) => [f.path, f.message]));
}

// ---------------------------------------------------------------- display

export function Card({ title, action, children, className = '', flush }: { title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; flush?: boolean }) {
  return (
    <section className={`card ${flush ? 'flush' : ''} ${className}`}>
      {(title || action) && (
        <div className="card-header">
          {typeof title === 'string' ? <h2>{title}</h2> : title}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

const TONES: Record<string, string> = {
  success: 'success', successful: 'success', approved: 'success', active: 'success', confirmed: 'success', split: 'success', passed: 'success',
  pending: 'warning', in_progress: 'info', pending_review: 'info', retrying: 'warning', initiated: 'info', draft: 'neutral', paused: 'neutral',
  partially_completed: 'warning', action_required: 'warning', awaiting_eligibility: 'warning', not_auto_split: 'info', unsplit: 'neutral', not_started: 'neutral',
  failed: 'danger', rejected: 'danger', reversed: 'danger', skipped: 'neutral',
};
const LABELS: Record<string, string> = { ...KYC_LABEL, ...EXEC_LABEL, success: 'Success', active: 'Active', paused: 'Paused', draft: 'Draft', retrying: 'Retrying', reversed: 'Reversed', skipped: 'Skipped', confirmed: 'Confirmed', initiated: 'Awaiting payment', unsplit: 'Not split', split: 'Split', awaiting_eligibility: 'Awaiting KYC', not_auto_split: 'Run Now available', passed: 'Passed' };

export function StatusBadge({ status, label }: { status: string; label?: string }) {
  return <span className={`badge badge-${TONES[status] ?? 'neutral'}`}>{label ?? LABELS[status] ?? titleCase(status)}</span>;
}

export function Alert({ tone = 'info', title, children, action }: { tone?: 'info' | 'warning' | 'danger' | 'success'; title?: string; children?: ReactNode; action?: ReactNode }) {
  const icon = { info: 'ℹ', warning: '⚠', danger: '⛔', success: '✓' }[tone];
  return (
    <div className={`alert alert-${tone}`} role={tone === 'danger' ? 'alert' : 'status'}>
      <span aria-hidden>{icon}</span>
      <div className="grow">
        {title && <div className="alert-title">{title}</div>}
        {children && <div className="small">{children}</div>}
      </div>
      {action}
    </div>
  );
}

export function Empty({ icon = '✦', title, children, action }: { icon?: string; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <div className="ico" aria-hidden>{icon}</div>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const msg = error instanceof Error ? error.message : 'Something went wrong.';
  return (
    <div className="empty" role="alert">
      <div className="ico" style={{ background: 'var(--danger-bg)', color: 'var(--danger)' }} aria-hidden>!</div>
      <h3>We couldn’t load this</h3>
      <p>{msg}</p>
      {onRetry && <Button variant="secondary" onClick={onRetry}>Try again</Button>}
    </div>
  );
}

export function Skeleton({ h = 18, w = '100%', style }: { h?: number; w?: number | string; style?: React.CSSProperties }) {
  return <div className="skeleton" style={{ height: h, width: w, ...style }} aria-hidden />;
}

export function Loading({ label = 'Loading…', rows = 4 }: { label?: string; rows?: number }) {
  return (
    <div role="status" aria-live="polite" className="stack" style={{ gap: 12 }}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => <Skeleton key={i} h={i === 0 ? 26 : 18} w={i === 0 ? '40%' : `${90 - i * 8}%`} />)}
    </div>
  );
}

// ---------------------------------------------------------------- page frame

/** AppLayout provides a slot above the white page panel; PageHeader portals its title + breadcrumb there. */
export const PageHeadSlot = createContext<HTMLElement | null>(null);

export function PageHeader({ title, subtitle, actions, back }: { title: string; subtitle?: ReactNode; actions?: ReactNode; back?: { to: string; label: string } }) {
  const slot = useContext(PageHeadSlot);
  if (!slot) {
    return (
      <div className="page-header">
        <div>
          {back && <Link to={back.to} className="back-link">← {back.label}</Link>}
          <h1>{title}</h1>
          {subtitle && <p>{subtitle}</p>}
        </div>
        {actions && <div className="actions">{actions}</div>}
      </div>
    );
  }
  const head = (
    <div className="page-head">
      <div>
        <h1>{back ? back.label : title}</h1>
        <ol className="crumbs" aria-label="Breadcrumb">
          <li><Link to="/dashboard">Dashboard</Link></li>
          {back && back.to !== '/dashboard' && <li><Link to={back.to}>{back.label}</Link></li>}
          <li aria-current="page">{title}</li>
        </ol>
      </div>
      {!back && actions && <div className="actions">{actions}</div>}
    </div>
  );
  return (
    <>
      {createPortal(head, slot)}
      {back && (
        <div className="page-header">
          <div className="back-row">
            <Link to={back.to} className="back-btn" aria-label={`Back to ${back.label}`}><Icon name="arrow-left" size={18} /></Link>
            <div>
              <h1>{title}</h1>
              {subtitle && <p>{subtitle}</p>}
            </div>
          </div>
          {actions && <div className="actions">{actions}</div>}
        </div>
      )}
    </>
  );
}

export function Pager({ page, pageSize, total, onPage, noun = 'entries' }: { page: number; pageSize: number; total: number; onPage: (p: number) => void; noun?: string }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const shown = Math.min(page * pageSize, total) - (page - 1) * pageSize;
  const nums: (number | '…')[] = [];
  for (let i = 1; i <= pages; i++) {
    if (i === 1 || i === pages || Math.abs(i - page) <= 1) nums.push(i);
    else if (nums[nums.length - 1] !== '…') nums.push('…');
  }
  return (
    <nav className="pager" aria-label="Pagination">
      <span>{total === 0 ? 'No results' : `Showing ${shown} of ${total.toLocaleString('en-NG')} ${noun}`}</span>
      {pages > 1 && (
        <div className="pages">
          <button disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page"><Icon name="chevron-left" size={14} /></button>
          {nums.map((n, i) => (n === '…' ? <span key={`e${i}`} className="muted">…</span> : <button key={n} aria-current={n === page ? 'page' : undefined} onClick={() => onPage(n)}>{n}</button>))}
          <button disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Next page"><Icon name="chevron-right" size={14} /></button>
        </div>
      )}
    </nav>
  );
}

const ICONS: Record<string, ReactNode> = {
  search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></>,
  bell: <><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" /><path d="M13.7 21a2 2 0 0 1-3.4 0" /></>,
  'chevron-right': <path d="m9 6 6 6-6 6" />,
  'chevron-left': <path d="m15 6-6 6 6 6" />,
  'chevron-down': <path d="m6 9 6 6 6-6" />,
  'arrow-left': <><path d="M19 12H5" /><path d="m12 19-7-7 7-7" /></>,
  'arrow-right': <><path d="M5 12h14" /><path d="m12 5 7 7-7 7" /></>,
  'arrow-up': <><path d="M12 19V5" /><path d="m5 12 7-7 7 7" /></>,
  eye: <><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></>,
  'eye-off': <><path d="M17.9 17.9A10 10 0 0 1 12 19c-6.5 0-10-7-10-7a18 18 0 0 1 4.1-5.1" /><path d="M9.9 5.1A9 9 0 0 1 12 5c6.5 0 10 7 10 7a18 18 0 0 1-2.2 3.2" /><path d="m2 2 20 20" /></>,
  plus: <><path d="M12 5v14" /><path d="M5 12h14" /></>,
  download: <><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 21h14" /></>,
  export: <><path d="M12 15V3" /><path d="m7 8 5-5 5 5" /><path d="M5 21h14" /></>,
  edit: <><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></>,
  trash: <><path d="M3 6h18" /><path d="M8 6V4h8v2" /><path d="M19 6l-1 14H6L5 6" /></>,
  copy: <><rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h10" /></>,
  refresh: <><path d="M21 12a9 9 0 1 1-3-6.7L21 8" /><path d="M21 3v5h-5" /></>,
  pause: <><rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" /></>,
  play: <path d="M7 4v16l13-8Z" />,
  wallet: <><rect x="3" y="6" width="18" height="14" rx="2" /><path d="M16 13h2" /><path d="M3 10h18" /></>,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>,
  menu: <><path d="M4 6h16" /><path d="M4 12h16" /><path d="M4 18h16" /></>,
};
export function Icon({ name, size = 16, className }: { name: keyof typeof ICONS | string; size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {ICONS[name]}
    </svg>
  );
}

/** Rounded search box used in table toolbars. */
export function SearchBox({ value, onChange, onSubmit, placeholder = 'Search', label = 'Search' }: { value: string; onChange: (v: string) => void; onSubmit?: () => void; placeholder?: string; label?: string }) {
  return (
    <form className="search" role="search" onSubmit={(e) => { e.preventDefault(); onSubmit?.(); }}>
      <Icon name="search" size={15} />
      <input className="input" aria-label={label} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} />
    </form>
  );
}

/** Pill-style segmented filter (All / Active / Paused…). */
export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => <button type="button" key={o.value} aria-pressed={value === o.value} onClick={() => onChange(o.value)}>{o.label}</button>)}
    </div>
  );
}

export function Progress({ value, label, tone }: { value: number; label: string; tone?: 'blue' }) {
  const pct = Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <div className={`progress ${tone ?? ''}`} role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
      <span style={{ width: `${pct}%` }} />
    </div>
  );
}

// ---------------------------------------------------------------- modal

export function Modal({ title, open, onClose, children, footer, size }: { title: string; open: boolean; onClose: () => void; children: ReactNode; footer?: ReactNode; size?: 'lg' }) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const node = ref.current!;
    const focusables = () => Array.from(node.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')).filter((el) => !el.hasAttribute('disabled'));
    (focusables()[1] ?? focusables()[0])?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'Tab') {
        const f = focusables();
        if (!f.length) return;
        if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      }
    };
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
      prev?.focus();
    };
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} className={`modal ${size === 'lg' ? 'modal-lg' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="modal-header">
          <h2 id={titleId}>{title}</h2>
          <button className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Close dialog">✕</button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

// ---------------------------------------------------------------- toasts

interface Toast { id: number; tone: 'info' | 'success' | 'error'; text: string }
const ToastCtx = createContext<(text: string, tone?: Toast['tone']) => void>(() => {});
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((text: string, tone: Toast['tone'] = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, tone, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" aria-live="polite" aria-atomic="false">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.tone}`} role={t.tone === 'error' ? 'alert' : 'status'}>
            <span aria-hidden>{t.tone === 'success' ? '✓' : t.tone === 'error' ? '!' : 'ℹ'}</span>
            <span>{t.text}</span>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

// ---------------------------------------------------------------- charts

export function Donut({ segments, size = 180, thickness = 18, center }: { segments: { value: number; color: string; label: string }[]; size?: number; thickness?: number; center?: ReactNode }) {
  const total = segments.reduce((s, x) => s + x.value, 0);
  const r = (size - thickness) / 2;
  const c = 2 * Math.PI * r;
  let offset = 0;
  return (
    <div className="donut-wrap" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={segments.map((s) => `${s.label} ${total ? Math.round((s.value / total) * 100) : 0}%`).join(', ')}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#e7ecf2" strokeWidth={thickness} />
        {total > 0 &&
          segments.map((s, i) => {
            const len = (s.value / total) * c;
            const el = (
              <circle key={i} cx={size / 2} cy={size / 2} r={r} fill="none" stroke={s.color} strokeWidth={thickness} strokeDasharray={`${Math.max(0, len - 2)} ${c}`} strokeDashoffset={-offset} transform={`rotate(-90 ${size / 2} ${size / 2})`} strokeLinecap="butt" />
            );
            offset += len;
            return el;
          })}
      </svg>
      {center && <div className="donut-center">{center}</div>}
    </div>
  );
}

export function PairBars({ data, colors = ['#1a85dc', '#0b1b2e'], labels }: { data: { label: string; a: number; b: number }[]; colors?: [string, string]; labels: [string, string] }) {
  const max = Math.max(1, ...data.flatMap((d) => [d.a, d.b]));
  return (
    <figure style={{ margin: 0 }}>
      <div className="bars" role="img" aria-label={data.map((d) => `${d.label}: ${labels[0]} ${d.a / 100}, ${labels[1]} ${d.b / 100}`).join('; ')}>
        {data.map((d) => (
          <div className="bar-col" key={d.label}>
            <div className="bar-pair">
              <div className="bar" style={{ height: `${(d.a / max) * 100}%`, background: colors[0] }} />
              <div className="bar" style={{ height: `${(d.b / max) * 100}%`, background: colors[1] }} />
            </div>
            <span className="tiny muted">{d.label}</span>
          </div>
        ))}
      </div>
      <figcaption className="legend mt-2">
        <span><i style={{ background: colors[0] }} />{labels[0]}</span>
        <span><i style={{ background: colors[1] }} />{labels[1]}</span>
      </figcaption>
    </figure>
  );
}

export const PALETTE = ['#2c9cf0', '#48d8f0', '#0a0a0a', '#0e4a6e', '#1e3a8a', '#7c3aed', '#16a34a', '#f05a28', '#d97706', '#475569'];

export function CopyButton({ text, label = 'Copy', variant = 'secondary' }: { text: string; label?: string; variant?: 'secondary' | 'on-dark' | 'ghost' }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className={`btn btn-${variant} btn-sm`}
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
      aria-live="polite"
    >
      {done ? 'Copied ✓' : label}
    </button>
  );
}
