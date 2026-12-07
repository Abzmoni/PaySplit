import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, del, get, patch, post } from '../api/client';
import { useMe, useMeta } from '../api/session';
import { Alert, Button, Card, CopyButton, Icon, Loading, PageHeader, SelectField, StatusBadge, TextField, fieldErrors, useToast } from '../components/ui';
import { dateTime, downloadUrl, fromKobo, KYC_LABEL, moneyShort, titleCase, toKobo } from '../lib/format';
import { WALLET_ICON } from './Dashboard';
import { ordinal } from './Onboarding';


export function SettingsPage() {
  return (
    <div className="page">
      <PageHeader title="Profile & Setting" />
      <div className="grid grid-side" style={{ alignItems: 'start' }}>
        <ProfileAside />
        <div className="stack">
          <ProfileSettings />
          <SalarySettings />
          <NotificationSettings />
          <SecuritySettings />
          <PrivacySettings />
        </div>
      </div>
    </div>
  );
}

function ProfileAside() {
  const { data: me } = useMe();
  const { data: acct } = useQuery({ queryKey: ['salary-account'], queryFn: () => get('/salary-account'), enabled: Boolean(me?.emailVerified) });
  const { data: wallets } = useQuery({ queryKey: ['wallets'], queryFn: () => get('/wallets') });
  if (!me) return <Card><Loading /></Card>;
  const initials = `${me.firstName[0] ?? ''}${me.lastName[0] ?? ''}`.toUpperCase();
  return (
    <div className="card stack">
      <div className="profile-card">
        <div className="row">
          <span className="avatar avatar-lg" aria-hidden>{initials}</span>
          <div>
            <div style={{ fontSize: 20, fontWeight: 500 }}>{me.firstName} {me.lastName}</div>
            <div className="tiny muted">{me.kycStatus === 'approved' ? 'Verified · Tier 2' : `KYC: ${KYC_LABEL[me.kycStatus] ?? me.kycStatus}`}</div>
          </div>
        </div>
        <div className="row-between small"><span className="muted">Account ID:</span><span className="row" style={{ gap: 6 }}>USER{me.id.replace(/-/g, '').slice(0, 7).toUpperCase()} <CopyButton text={me.id} label="Copy" variant="ghost" /></span></div>
        <div className="row-between small"><span className="muted">Member since:</span><span>{new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' }).format(new Date(me.createdAt))}</span></div>
        {me.kycStatus !== 'approved' && <Link to="/onboarding" className="btn btn-outline btn-block">Complete KYC</Link>}
      </div>
      <h2 style={{ padding: '0 4px' }}>Account Details</h2>
      <div className="inset stack" style={{ gap: 10 }}>
        {acct?.status === 'active' ? (
          <>
            <div className="row-between" style={{ alignItems: 'flex-start' }}>
              <div className="kv"><span className="k">Account Number:</span><span className="big-number">{acct.accountNumber}</span></div>
              <CopyButton text={`${acct.accountName}
${acct.accountNumber}
${acct.bankName}`} label="Copy" variant="ghost" />
            </div>
            <div className="kv"><span className="k">Account Name:</span><span className="v">{acct.accountName}</span></div>
            <div className="kv"><span className="k">Bank Name:</span><span className="v">{acct.bankName}</span></div>
          </>
        ) : (
          <p className="small muted">Your salary account appears here once your identity is verified.</p>
        )}
      </div>
      {wallets && wallets.length > 0 && (
        <>
          <h2 style={{ padding: '0 4px' }}>Wallets</h2>
          <div className="stack" style={{ gap: 8 }}>
            {wallets.slice(0, 4).map((w: any, i: number) => (
              <Link key={w.id} to={`/wallets/${w.id}`} className={`wallet-tile tone-${i % 5}`}>
                <span className="ico" aria-hidden>{WALLET_ICON[w.category] ?? '💼'}</span>
                <span style={{ flex: 1, minWidth: 0 }}><span className="truncate" style={{ display: 'block', fontWeight: 500 }}>{w.name}</span><span className="tiny muted">{titleCase(w.category)}</span></span>
                <span className="strong">{moneyShort(w.balance)}</span>
                <Icon name="chevron-right" />
              </Link>
            ))}
          </div>
        </>
      )}
      <h2 style={{ padding: '0 4px' }}>Here to help</h2>
      <div className="inset small">
        <p className="muted">Questions about your account? Our support team is available around the clock.</p>
        <a className="mt-1" style={{ display: 'inline-block' }} href="mailto:support@paysplit.app">Contact support →</a>
      </div>
    </div>
  );
}

function TransferLimits() {
  const { data: me } = useMe();
  const { data: meta } = useMeta();
  if (!me || !meta?.limits) return null;
  const verified = me.kycStatus === 'approved';
  const l = verified ? meta.limits.verified : meta.limits.unverified;
  return (
    <Card title="Transaction limits" action={<span className={`badge ${verified ? 'badge-success' : 'badge-warning'}`}>{verified ? 'Tier 2 · Verified' : 'Tier 1 · Unverified'}</span>}>
      <dl className="dl">
        <dt>Per beneficiary transfer</dt><dd>{verified ? moneyShort(l.maxPerTransfer) : 'Not available until verified'}</dd>
        <dt>Transfers in any 24 hours</dt><dd>{verified ? moneyShort(l.dailyTransferLimit) : 'Not available until verified'}</dd>
        <dt>Wallet allocations</dt><dd>No limit (money stays in PaySplit)</dd>
      </dl>
      <p className="tiny muted mt-2">A transfer rule over a limit is skipped for that payday, never part-paid, and the money stays in your salary account.</p>
    </Card>
  );
}

function ProfileSettings() {
  const { data: me } = useMe();
  const { data: meta } = useMeta();
  const qc = useQueryClient();
  const toast = useToast();
  const [form, setForm] = useState({ firstName: '', lastName: '', phone: '' });
  useEffect(() => { if (me) setForm({ firstName: me.firstName, lastName: me.lastName, phone: me.phone ?? '' }); }, [me]);
  const save = useMutation({ mutationFn: () => patch('/me', { firstName: form.firstName, lastName: form.lastName, ...(form.phone ? { phone: form.phone } : {}) }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['me'] }); toast('Profile saved', 'success'); } });
  if (!me) return <Loading />;
  const locked = !['not_started', 'action_required'].includes(me.kycStatus);
  const fe = fieldErrors(save.error);
  return (
    <div className="stack">
      <Card title="Personal details">
        <form className="form" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          {save.error && !fe.firstName && <Alert tone="danger">{(save.error as Error).message}</Alert>}
          <div className="form-row">
            <TextField label="First name" value={form.firstName} disabled={locked} onChange={(e) => setForm({ ...form, firstName: e.target.value })} error={fe.firstName} />
            <TextField label="Last name" value={form.lastName} disabled={locked} onChange={(e) => setForm({ ...form, lastName: e.target.value })} error={fe.lastName} />
          </div>
          {locked && <p className="tiny muted">Your legal name is locked after identity verification starts.</p>}
          <TextField label="Email" value={me.email} disabled hint="Contact support to change your email address." />
          <div className="form-row">
            <TextField label="Country" value={meta?.countries.find((c) => c.code === me.country)?.name ?? 'Not set'} disabled />
            <TextField label="Phone (international format)" type="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="+2348012345678" />
          </div>
          <div><Button type="submit" loading={save.isPending}>Save changes</Button></div>
        </form>
      </Card>
      <TransferLimits />
      <Card title="Identity verification">
        <div className="row-between">
          <span>Status</span>
          <StatusBadge status={me.kycStatus} label={KYC_LABEL[me.kycStatus]} />
        </div>
        {me.kycStatus !== 'approved' && <Link to="/onboarding" className="btn btn-primary btn-sm mt-2">Continue verification</Link>}
      </Card>
    </div>
  );
}

function SalarySettings() {
  const { data: me } = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const acct = useQuery({ queryKey: ['salary-account'], queryFn: () => get('/salary-account') });
  const [day, setDay] = useState('');
  const [amount, setAmount] = useState('');
  useEffect(() => { if (me) { setDay(me.expectedSalaryDay ? String(me.expectedSalaryDay) : ''); setAmount(fromKobo(me.expectedSalaryAmount)); } }, [me]);
  const amountKobo = amount ? toKobo(amount) : null;
  const save = useMutation({
    mutationFn: () => patch('/me', { expectedSalaryDay: day ? Number(day) : null, expectedSalaryAmount: amountKobo }),
    onSuccess: () => { qc.invalidateQueries(); toast('Salary settings saved', 'success'); },
  });
  return (
    <div className="stack">
      <Card title="Salary account">
        {acct.data?.status === 'active' ? (
          <dl className="dl">
            <dt>Account number</dt><dd className="mono">{acct.data.accountNumber}</dd>
            <dt>Account name</dt><dd>{acct.data.accountName}</dd>
            <dt>Bank</dt><dd>{acct.data.bankName}</dd>
          </dl>
        ) : (
          <p className="small muted">{acct.data?.status === 'pending' ? 'Your account is being created.' : 'You’ll get a dedicated salary account after identity verification.'}</p>
        )}
      </Card>
      <Card title="Payday">
        <form className="form" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          {save.error && <Alert tone="danger">{(save.error as Error).message}</Alert>}
          <SelectField label="Expected salary day" value={day} onChange={(e) => setDay(e.target.value)} placeholder="Not set" options={Array.from({ length: 31 }, (_, i) => ({ value: String(i + 1), label: `${ordinal(i + 1)} of the month` }))} hint="An estimate used for reminders. Splits run only when salary actually arrives." />
          <TextField label="Usual salary amount (optional)" prefix="₦" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} error={amount && !amountKobo ? 'Enter a valid amount' : undefined} hint="Used to check your rules don’t allocate more than you earn." />
          <div><Button type="submit" loading={save.isPending} disabled={Boolean(amount && !amountKobo)}>Save</Button></div>
        </form>
      </Card>
    </div>
  );
}

const PREFS: { key: string; label: string; desc: string }[] = [
  { key: 'email_salary_received', label: 'Salary received', desc: 'Email me when salary lands in my PaySplit account.' },
  { key: 'email_split_summary', label: 'Split completed and monthly summary', desc: 'Email me when a split completes and a summary each month.' },
  { key: 'email_receipts', label: 'Transfer receipts', desc: 'Email me a receipt for each successful transfer.' },
  { key: 'email_reminders', label: 'Upcoming payday reminders', desc: 'Email me the day before my expected salary.' },
];

function NotificationSettings() {
  const { data: me } = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const save = useMutation({ mutationFn: (p: Record<string, boolean>) => patch('/me/notification-prefs', p), onSuccess: () => { qc.invalidateQueries({ queryKey: ['me'] }); toast('Preferences saved', 'success'); } });
  if (!me) return <Loading />;
  return (
    <Card title="Notifications">
      <div className="toggle-list">
        <div className="segmented" style={{ marginBottom: 6 }}><button type="button" aria-pressed="true">Email Notifications</button></div>
        {PREFS.map((p) => (
          <label className="toggle-row" key={p.key} style={{ cursor: 'pointer' }}>
            <span><span style={{ display: 'block' }}>{p.label}</span><span className="tiny muted">{p.desc}</span></span>
            <input type="checkbox" role="switch" className="switch" checked={me.notificationPrefs[p.key] !== false} onChange={(e) => save.mutate({ [p.key]: e.target.checked })} />
          </label>
        ))}
      </div>
      <div className="mt-2" />
      <Alert tone="info">Security alerts, failed or reversed transfers, and verification results are always sent. In-app notifications are always on.</Alert>
    </Card>
  );
}

function SecuritySettings() {
  const toast = useToast();
  const qc = useQueryClient();
  const [form, setForm] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
  const change = useMutation({ mutationFn: () => post('/auth/change-password', form), onSuccess: () => { toast('Password changed. Other sessions were signed out.', 'success'); setForm({ currentPassword: '', newPassword: '', confirmPassword: '' }); qc.invalidateQueries({ queryKey: ['sessions'] }); } });
  const sessions = useQuery({ queryKey: ['sessions'], queryFn: () => get('/me/sessions') });
  const revoke = useMutation({ mutationFn: (id: string) => del(`/me/sessions/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['sessions'] }) });
  const err = change.error as ApiError | null;
  return (
    <div className="stack">
      <Card title="Security">
        <form className="form" onSubmit={(e) => { e.preventDefault(); change.mutate(); }}>
          {err && <Alert tone="danger">{err.message}</Alert>}
          <TextField label="Current password" type="password" autoComplete="current-password" value={form.currentPassword} onChange={(e) => setForm({ ...form, currentPassword: e.target.value })} required />
          <TextField label="New password" type="password" autoComplete="new-password" value={form.newPassword} onChange={(e) => setForm({ ...form, newPassword: e.target.value })} hint="At least 10 characters, with upper and lower case letters and a number." required />
          <TextField label="Confirm new password" type="password" autoComplete="new-password" value={form.confirmPassword} onChange={(e) => setForm({ ...form, confirmPassword: e.target.value })} error={form.confirmPassword && form.confirmPassword !== form.newPassword ? 'Passwords do not match' : undefined} required />
          <div><Button type="submit" loading={change.isPending} disabled={!form.currentPassword || !form.newPassword || form.newPassword !== form.confirmPassword}>Update password</Button></div>
        </form>
      </Card>
      <Card title="Active sessions">
        {sessions.isLoading && <Loading rows={2} />}
        <ul className="list">
          {sessions.data?.map((s: any) => (
            <li className="list-item" key={s.id}>
              <span className="grow">
                <span className="strong small" style={{ display: 'block' }}>{s.userAgent?.slice(0, 80) ?? 'Unknown device'}</span>
                <span className="tiny muted">IP {s.ip ?? 'unknown'} · last active {dateTime(s.lastSeenAt)}</span>
              </span>
              {s.current ? <span className="badge badge-success">This device</span> : <Button size="sm" variant="secondary" onClick={() => revoke.mutate(s.id)}>Sign out</Button>}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

function PrivacySettings() {
  return (
    <Card title="Your data">
      <p className="small muted">Download a copy of everything PaySplit holds about you: profile, verification results (ID numbers are never exported in full), wallets, beneficiaries, rules, transactions and notifications.</p>
      <Button variant="secondary" className="mt-2" onClick={() => downloadUrl('/me/export')}>Download my data (JSON)</Button>
      <p className="tiny muted mt-2">Financial records are retained as required by law even if you close your account.</p>
    </Card>
  );
}
