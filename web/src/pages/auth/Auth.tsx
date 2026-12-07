import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, post } from '../../api/client';
import { useMe, useMeta } from '../../api/session';
import { Alert, Button, Icon, TextField, fieldErrors } from '../../components/ui';
import { BrandMark } from '../../layouts/AppLayout';

export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="auth">
      <header className="auth-top">
        <Link to="/login" className="brand"><BrandMark /> Paysplit</Link>
        <nav className="links" aria-label="Account">
          <Link to="/login">Login →</Link>
          <Link to="/register" className="btn btn-primary btn-sm">Get Started →</Link>
        </nav>
      </header>
      <main className="auth-main" id="main">
        <div className="auth-pitch">
          <h2>We automate salary partitions that ignite financial clarity.</h2>
          <p>Set rules once. Every payday PaySplit moves money to savings and sends it to the people you support, with a record of every naira.</p>
          <div className="auth-preview" aria-hidden>
            <div className="small" style={{ color: '#9aa6b5', marginBottom: 6 }}>Salary received · ₦600,000</div>
            <div className="line"><span>Tithe · 10%</span><span>₦60,000</span></div>
            <div className="line"><span>Mum</span><span>₦100,000</span></div>
            <div className="line"><span>Brother</span><span>₦50,000</span></div>
            <div className="line"><span>Savings wallet</span><span>₦200,000</span></div>
            <div className="line" style={{ fontWeight: 600 }}><span>Left in salary account</span><span>₦190,000</span></div>
          </div>
          <p className="tiny" style={{ color: '#6b7685', marginTop: 18 }}>Sandbox build · no real money moves</p>
        </div>
        <div className="auth-card">
          <div className="auth-logo"><BrandMark size={56} color="#0a0a0a" /></div>
          {children}
        </div>
      </main>
    </div>
  );
}

function PasswordField({ label, value, onChange, error, autoComplete, hint }: { label: string; value: string; onChange: (v: string) => void; error?: string; autoComplete: string; hint?: string }) {
  const [show, setShow] = useState(false);
  return (
    <div style={{ position: 'relative' }}>
      <TextField label={label} type={show ? 'text' : 'password'} value={value} onChange={(e) => onChange(e.target.value)} error={error} autoComplete={autoComplete} hint={hint} placeholder="••••••" required style={{ paddingRight: 48 }} />
      <button type="button" className="act-btn" style={{ position: 'absolute', right: 10, top: 34 }} onClick={() => setShow((s) => !s)} aria-pressed={show} aria-label={show ? 'Hide password' : 'Show password'}>
        <Icon name={show ? 'eye-off' : 'eye'} size={20} />
      </button>
    </div>
  );
}

export function LoginPage() {
  const { data: me } = useMe();
  const [params] = useSearchParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const nextParam = params.get('next');
  const next = nextParam && nextParam.startsWith('/') && !nextParam.startsWith('//') ? nextParam : '/dashboard';
  if (me) return <Navigate to={me.emailVerified ? next : '/verify-email'} replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post('/auth/login', { email, password });
      await qc.invalidateQueries();
      nav(next);
    } catch (err) {
      setError(err as ApiError);
    } finally {
      setBusy(false);
    }
  };
  const fe = fieldErrors(error);
  return (
    <AuthLayout>
      <h1>Welcome back!</h1>
      <p>Please enter your details, to log in to your account</p>
      <form className="form" onSubmit={submit} noValidate>
        {error && !error.fields && <Alert tone="danger">{error.message}</Alert>}
        <TextField label="Email" type="email" autoComplete="email" placeholder="Enter your email" value={email} onChange={(e) => setEmail(e.target.value)} error={fe.email} required />
        <PasswordField label="Password" value={password} onChange={setPassword} autoComplete="current-password" error={fe.password} />
        <div className="right"><Link to="/forgot-password" style={{ fontWeight: 500 }}>Forgot password</Link></div>
        <div className="divider" />
        <Button type="submit" loading={busy} block className="btn-lg">Confirm</Button>
        <p className="foot">Don’t have an account? <Link to="/register">Create One</Link></p>
      </form>
    </AuthLayout>
  );
}

export function RegisterPage() {
  const { data: meta } = useMeta();
  const [form, setForm] = useState({ firstName: '', lastName: '', email: '', password: '', confirmPassword: '' });
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const checks = [
    { ok: form.password.length >= 10, label: 'At least 10 characters' },
    { ok: /[A-Z]/.test(form.password), label: 'An uppercase letter' },
    { ok: /[a-z]/.test(form.password), label: 'A lowercase letter' },
    { ok: /\d/.test(form.password), label: 'A number' },
  ];
  const mismatch = form.confirmPassword.length > 0 && form.confirmPassword !== form.password;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (mismatch || checks.some((c) => !c.ok)) return;
    setBusy(true);
    setError(null);
    try {
      await post('/auth/register', form);
      setDone(true);
    } catch (err) {
      setError(err as ApiError);
    } finally {
      setBusy(false);
    }
  };
  if (done) {
    return (
      <AuthLayout>
        <h1>Check your inbox</h1>
        <p>We sent a verification link to <strong>{form.email}</strong>. Open it to verify your email and continue.</p>
        <ResendVerification email={form.email} />
        <p className="small muted mt-3">Already verified? <Link to="/login">Sign in</Link></p>
      </AuthLayout>
    );
  }
  const fe = fieldErrors(error);
  return (
    <AuthLayout>
      <h1>Create your account</h1>
      <p>It takes about two minutes. You can set up rules before verifying your identity.</p>
      <form className="form" onSubmit={submit} noValidate>
        {error && !error.fields && <Alert tone="danger">{error.message}</Alert>}
        <div className="form-row">
          <TextField label="First name" autoComplete="given-name" value={form.firstName} onChange={set('firstName')} error={fe.firstName} required />
          <TextField label="Last name" autoComplete="family-name" value={form.lastName} onChange={set('lastName')} error={fe.lastName} required />
        </div>
        <TextField label="Email address" type="email" autoComplete="email" value={form.email} onChange={set('email')} error={fe.email} required />
        <PasswordField label="Password" value={form.password} onChange={(v) => setForm((f) => ({ ...f, password: v }))} autoComplete="new-password" error={fe.password ?? (error?.code === 'weak_password' ? error.message : undefined)} />
        <ul className="list small" aria-label="Password requirements" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
          {checks.map((c) => (
            <li key={c.label} style={{ color: c.ok ? 'var(--success)' : 'var(--muted)' }}>
              <span aria-hidden>{c.ok ? '✓' : '○'}</span> {c.label}<span className="sr-only">{c.ok ? ' (met)' : ' (not met)'}</span>
            </li>
          ))}
        </ul>
        <PasswordField label="Confirm password" value={form.confirmPassword} onChange={(v) => setForm((f) => ({ ...f, confirmPassword: v }))} autoComplete="new-password" error={mismatch ? 'Passwords do not match' : fe.confirmPassword} />
        <Button type="submit" loading={busy} block className="btn-lg" disabled={mismatch || checks.some((c) => !c.ok)}>Create account</Button>
        <p className="small muted" style={{ textAlign: 'center' }}>Already have an account? <Link to="/login">Sign in</Link></p>
        {meta && <span className="sr-only">{meta.passwordRules}</span>}
      </form>
    </AuthLayout>
  );
}

function ResendVerification({ email: initial }: { email?: string }) {
  const [email, setEmail] = useState(initial ?? '');
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="form mt-2"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          const r = await post('/auth/resend-verification', { email });
          setMsg({ tone: 'success', text: r.message });
        } catch (err) {
          setMsg({ tone: 'danger', text: (err as Error).message });
        } finally {
          setBusy(false);
        }
      }}
    >
      {!initial && <TextField label="Email address" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />}
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
      <Button variant="secondary" type="submit" loading={busy}>Resend verification email</Button>
    </form>
  );
}

export function VerifyEmailPage() {
  const [params] = useSearchParams();
  const token = params.get('token');
  const { data: me } = useMe();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [state, setState] = useState<'idle' | 'verifying' | 'done' | 'error'>(token ? 'verifying' : 'idle');
  const [error, setError] = useState('');
  const ran = useRef(false);
  useEffect(() => {
    if (!token || ran.current) return;
    ran.current = true;
    post('/auth/verify-email', { token })
      .then(async () => {
        setState('done');
        await qc.invalidateQueries({ queryKey: ['me'] });
      })
      .catch((e) => {
        setState('error');
        setError(e.message);
      });
  }, [token, qc]);

  if (!token && me?.emailVerified) return <Navigate to="/dashboard" replace />;
  return (
    <AuthLayout>
      {state === 'verifying' && <><h1>Verifying your email…</h1><p role="status">One moment.</p></>}
      {state === 'done' && (
        <>
          <h1>Email verified</h1>
          <p>Next, tell us your country and verify your identity to unlock salary splitting.</p>
          <div className="stack">
            <Button onClick={() => nav(me ? '/onboarding' : '/login?next=/onboarding')}>{me ? 'Continue setup' : 'Sign in to continue'}</Button>
            {me && <Button variant="secondary" onClick={() => nav('/dashboard')}>Go to dashboard</Button>}
          </div>
        </>
      )}
      {state === 'error' && (
        <>
          <h1>Link not valid</h1>
          <Alert tone="danger">{error}</Alert>
          <ResendVerification email={me?.email} />
        </>
      )}
      {state === 'idle' && (
        <>
          <h1>Verify your email</h1>
          <p>We sent a verification link to {me?.email ? <strong>{me.email}</strong> : 'your email'}. You need to verify it before continuing.</p>
          <ResendVerification email={me?.email} />
        </>
      )}
    </AuthLayout>
  );
}

export function ForgotPasswordPage({ admin }: { admin?: boolean }) {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <AuthLayout>
      <h1>Reset your password</h1>
      <p>Enter your email and we’ll send a reset link that expires in 30 minutes.</p>
      {sent ? (
        <Alert tone="success" title="Check your inbox">If an account exists for {email}, a reset link is on its way.</Alert>
      ) : (
        <form
          className="form"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError('');
            try {
              await post(admin ? '/admin/auth/forgot-password' : '/auth/forgot-password', { email });
              setSent(true);
            } catch (err) {
              setError((err as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {error && <Alert tone="danger">{error}</Alert>}
          <TextField label="Email address" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          <Button type="submit" loading={busy} block className="btn-lg">Send reset link</Button>
        </form>
      )}
      <p className="small muted mt-3"><Link to={admin ? '/admin/login' : '/login'}>Back to sign in</Link></p>
    </AuthLayout>
  );
}

export function ResetPasswordPage({ admin }: { admin?: boolean }) {
  const [params] = useSearchParams();
  const nav = useNavigate();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const token = params.get('token') ?? '';
  return (
    <AuthLayout>
      <h1>Choose a new password</h1>
      <p>For your security, this signs you out of all other devices.</p>
      <form
        className="form"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            await post(admin ? '/admin/auth/reset-password' : '/auth/reset-password', { token, password, confirmPassword: confirm });
            nav(admin ? '/admin/login?reset=1' : '/login?reset=1');
          } catch (err) {
            setError(err as ApiError);
          } finally {
            setBusy(false);
          }
        }}
      >
        {!token && <Alert tone="danger">This reset link is incomplete. Request a new one.</Alert>}
        {error && <Alert tone="danger">{error.message}</Alert>}
        <PasswordField label="New password" value={password} onChange={setPassword} autoComplete="new-password" hint="At least 10 characters, with upper and lower case letters and a number." />
        <PasswordField label="Confirm new password" value={confirm} onChange={setConfirm} autoComplete="new-password" error={confirm && confirm !== password ? 'Passwords do not match' : undefined} />
        <Button type="submit" loading={busy} disabled={!token || !password || password !== confirm} block className="btn-lg">Update password</Button>
      </form>
    </AuthLayout>
  );
}
