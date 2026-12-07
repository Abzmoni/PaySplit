import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode, type InputHTMLAttributes, type SelectHTMLAttributes, type ButtonHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { ApiError } from '../api/client';
import { EXEC_LABEL, KYC_LABEL, titleCase } from '../lib/format';

// ---------------------------------------------------------------- buttons

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'on-dark'; size?: 'sm'; loading?: boolean; block?: boolean };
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
const LABELS: Record<string, string> = { ...KYC_LABEL, ...EXEC_LABEL, success: 'Successful', active: 'Active', paused: 'Paused', draft: 'Draft', retrying: 'Retrying', reversed: 'Reversed', skipped: 'Skipped', confirmed: 'Confirmed', initiated: 'Awaiting payment', unsplit: 'Not split', split: 'Split', awaiting_eligibility: 'Awaiting KYC', not_auto_split: 'Run Now available', passed: 'Passed' };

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

export function PageHeader({ title, subtitle, actions, back }: { title: string; subtitle?: ReactNode; actions?: ReactNode; back?: { to: string; label: string } }) {
  return (
    <div>
      {back && <Link to={back.to} className="back-link">← {back.label}</Link>}
      <div className="page-header">
        <div>
          <h1>{title}</h1>
          {subtitle && <p>{subtitle}</p>}
        </div>
        {actions && <div className="actions">{actions}</div>}
      </div>
    </div>
  );
}

export function Pager({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <nav className="pager" aria-label="Pagination">
      <span>{total === 0 ? 'No results' : `Showing ${(page - 1) * pageSize + 1}–${Math.min(page * pageSize, total)} of ${total}`}</span>
      <div className="row">
        <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</Button>
        <Button variant="secondary" size="sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</Button>
      </div>
    </nav>
  );
}

export function Progress({ value, label }: { value: number; label: string }) {
  const pct = Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <div className="progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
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

export const PALETTE = ['#1a85dc', '#6d3fd1', '#12773a', '#c0266d', '#d97706', '#0e7490', '#475569', '#9333ea', '#be123c', '#15803d'];

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className="btn btn-on-dark btn-sm"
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
