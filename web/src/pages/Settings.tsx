import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, del, get, patch, post } from '../api/client';
import { useMe, useMeta } from '../api/session';
import { Alert, Button, Card, Loading, SelectField, StatusBadge, TextField, fieldErrors, useToast } from '../components/ui';
import { dateTime, downloadUrl, fromKobo, KYC_LABEL, toKobo } from '../lib/format';
import { ordinal } from './Onboarding';

const TABS = ['Profile', 'Salary', 'Notifications', 'Security', 'Privacy'] as const;

export function SettingsPage() {
  const [tab, setTab] = useState<(typeof TABS)[number]>('Profile');
  return (
    <div className="page" style={{ maxWidth: 900 }}>
      <h1>Settings</h1>
      <div className="tabs mt-2" role="tablist">
        {TABS.map((t) => <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>{t}</button>)}
      </div>
      {tab === 'Profile' && <ProfileSettings />}
      {tab === 'Salary' && <SalarySettings />}
      {tab === 'Notifications' && <NotificationSettings />}
      {tab === 'Security' && <SecuritySettings />}
      {tab === 'Privacy' && <PrivacySettings />}
    </div>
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
    <Card title="Email notifications">
      {PREFS.map((p) => (
        <div className="toggle-row" key={p.key}>
          <label className="checkbox" style={{ flex: 1 }}>
            <input type="checkbox" checked={me.notificationPrefs[p.key] !== false} onChange={(e) => save.mutate({ [p.key]: e.target.checked })} />
            <span><span className="strong">{p.label}</span><span className="small muted" style={{ display: 'block' }}>{p.desc}</span></span>
          </label>
        </div>
      ))}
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
      <Card title="Change password">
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
