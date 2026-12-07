import { useEffect, useState, type FormEvent } from 'react';
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, get, newIdempotencyKey, patch, post, qs } from '../../api/client';
import { useAdminMe } from '../../api/session';
import { Alert, Button, Card, Empty, ErrorState, Loading, Modal, PageHeader, Pager, SelectField, StatusBadge, TextField, fieldErrors, useToast } from '../../components/ui';
import { BrandMark } from '../../layouts/AppLayout';
import { AuthLayout } from '../auth/Auth';
import { allocationLabel, cycleLabel, dateTime, EXEC_LABEL, KYC_LABEL, money, titleCase, toKobo } from '../../lib/format';
import { SplitDetailPage } from '../Activity';

const RECEIPT_LABEL: Record<string, string> = {
  unsplit: 'Not yet split',
  split: 'Split',
  awaiting_eligibility: 'Awaiting eligibility',
  not_auto_split: 'Extra payment (manual split)',
};

// ------------------------------------------------------------------ auth + layout

export function AdminLoginPage() {
  const { data: me } = useAdminMe();
  const [params] = useSearchParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  if (me) return <Navigate to="/admin" replace />;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post('/admin/auth/login', { email, password });
      await qc.invalidateQueries({ queryKey: ['admin-me'] });
      nav('/admin');
    } catch (err) {
      setError(err as ApiError);
    } finally {
      setBusy(false);
    }
  };
  const fe = fieldErrors(error);
  return (
    <AuthLayout>
      <span className="badge badge-purple">Admin console</span>
      <h1 className="mt-2">Admin sign in</h1>
      <p>Operations access for PaySplit staff. User accounts can’t sign in here.</p>
      <form className="form" onSubmit={submit} noValidate>
        {params.get('reset') && <Alert tone="success">Password updated. Sign in with your new password.</Alert>}
        {error && !error.fields && <Alert tone="danger">{error.message}</Alert>}
        <TextField label="Email address" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} error={fe.email} required />
        <TextField label="Password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} error={fe.password} required />
        <div className="right small"><Link to="/admin/forgot-password">Forgot password?</Link></div>
        <Button type="submit" loading={busy} block>Sign in</Button>
      </form>
    </AuthLayout>
  );
}

const ADMIN_NAV = [
  { to: '/admin', label: 'Overview', end: true },
  { to: '/admin/users', label: 'Users' },
  { to: '/admin/salary-receipts', label: 'Salary transactions' },
  { to: '/admin/payins', label: 'Test pay-ins' },
  { to: '/admin/reconciliation', label: 'Reconciliation' },
  { to: '/admin/audit', label: 'Audit log' },
];

export function AdminLayout() {
  const { data: me, isLoading } = useAdminMe();
  const qc = useQueryClient();
  const nav = useNavigate();
  const loc = useLocation();
  const [navOpen, setNavOpen] = useState(false);
  useEffect(() => setNavOpen(false), [loc.pathname]);
  if (isLoading) return <div className="center-screen"><Loading /></div>;
  if (!me) return <Navigate to="/admin/login" replace />;
  const logout = async () => {
    await post('/admin/auth/logout').catch(() => {});
    qc.removeQueries({ queryKey: ['admin-me'] });
    nav('/admin/login');
  };
  return (
    <>
      <a href="#main" className="skip-link">Skip to content</a>
      <div className="sandbox-banner" role="note">Admin console · sandbox environment</div>
      <header className="topbar">
        <div className="topbar-inner">
          <button className="icon-btn mobile-nav-toggle" aria-label="Menu" aria-expanded={navOpen} onClick={() => setNavOpen((o) => !o)}>☰</button>
          <Link to="/admin" className="brand"><BrandMark /> PaySplit <span className="badge badge-purple" style={{ marginLeft: 6 }}>Admin</span></Link>
          <nav className={`nav ${navOpen ? 'open' : ''}`} aria-label="Admin">
            {ADMIN_NAV.map((n) => <NavLink key={n.to} to={n.to} end={n.end}>{n.label}</NavLink>)}
          </nav>
          <div className="topbar-actions">
            <NavLink to="/admin/settings" className="small hide-sm" style={{ color: 'inherit' }}>{me.firstName}</NavLink>
            <Button size="sm" variant="secondary" onClick={logout}>Sign out</Button>
          </div>
        </div>
      </header>
      <main id="main" tabIndex={-1}>
        <Outlet />
      </main>
    </>
  );
}

// ------------------------------------------------------------------ overview

export function AdminOverviewPage() {
  const { data: o, isLoading, error, refetch } = useQuery({ queryKey: ['admin', 'overview'], queryFn: () => get('/admin/overview'), refetchInterval: 20_000 });
  if (isLoading) return <div className="page"><Card><Loading /></Card></div>;
  if (error || !o) return <div className="page"><ErrorState error={error} onRetry={refetch} /></div>;
  const ex = o.executionsByStatus ?? {};
  const tr = o.transfersByStatus ?? {};
  return (
    <div className="page">
      <PageHeader title="Overview" subtitle={<>Payments provider: <strong>{o.provider}</strong>{o.providerSimulated ? ' (local simulator)' : ' (test mode)'}</>} actions={<Link className="btn btn-primary" to="/admin/payins/new">New test pay-in</Link>} />
      {o.failedJobs > 0 && <div style={{ marginBottom: 16 }}><Alert tone="danger" title="Background jobs failed">{o.failedJobs} job(s) exhausted their retries. Check the server logs.</Alert></div>}
      {o.lastReconciliation?.mismatches > 0 && <div style={{ marginBottom: 16 }}><Alert tone="warning" title="Reconciliation mismatches" action={<Link to="/admin/reconciliation">Review</Link>}>The last run found {o.lastReconciliation.mismatches} mismatch(es).</Alert></div>}
      <div className="grid grid-4">
        <Card><div className="stat"><span className="stat-label">Users</span><span className="stat-value">{o.users}</span><span className="stat-sub">{o.verified} verified · {o.unverified} not verified</span></div></Card>
        <Card><div className="stat"><span className="stat-label">Salary received</span><span className="stat-value">{money(o.totalSalaryPaid)}</span><span className="stat-sub">{o.salaryPayments} payments</span></div></Card>
        <Card><div className="stat"><span className="stat-label">Splits</span><span className="stat-value">{Object.values(ex).reduce((a: number, b: any) => a + b, 0) as number}</span><span className="stat-sub">{ex.successful ?? 0} successful · {ex.partially_completed ?? 0} partial · {ex.pending ?? 0} pending</span></div></Card>
        <Card><div className="stat"><span className="stat-label">Beneficiary transfers</span><span className="stat-value">{Object.values(tr).reduce((a: number, b: any) => a + b, 0) as number}</span><span className="stat-sub">{tr.success ?? 0} paid · {(tr.pending ?? 0) + (tr.retrying ?? 0)} in flight · {tr.failed ?? 0} failed</span></div></Card>
      </div>
      <div className="grid grid-2 mt-3">
        <Card title="Last reconciliation" action={<Link className="small" to="/admin/reconciliation">Open</Link>}>
          {o.lastReconciliation ? (
            <div className="row-between"><span className="small">{dateTime(o.lastReconciliation.finished_at)}</span><StatusBadge status={o.lastReconciliation.mismatches ? 'failed' : 'success'} label={o.lastReconciliation.mismatches ? `${o.lastReconciliation.mismatches} mismatches` : 'All checks passed'} /></div>
          ) : <p className="small muted">No runs yet.</p>}
        </Card>
        <Card title="Quick links">
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <Link className="btn btn-secondary btn-sm" to="/admin/users">Find a user</Link>
            <Link className="btn btn-secondary btn-sm" to="/admin/salary-receipts">Salary transactions</Link>
            <Link className="btn btn-secondary btn-sm" to="/admin/audit">Audit log</Link>
          </div>
        </Card>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ users

export function AdminUsersPage() {
  const [params, setParams] = useSearchParams();
  const page = Number(params.get('page') ?? 1);
  const q = params.get('q') ?? '';
  const [search, setSearch] = useState(q);
  const nav = useNavigate();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['admin', 'users', q, page], queryFn: () => get(`/admin/users${qs({ q, page, pageSize: 20 })}`) });
  return (
    <div className="page">
      <PageHeader title="Users" />
      <Card flush>
        <form className="filters" role="search" style={{ padding: '18px 18px 0' }} onSubmit={(e) => { e.preventDefault(); setParams(search ? { q: search } : {}); }}>
          <TextField label="Search" placeholder="Name or email" value={search} onChange={(e) => setSearch(e.target.value)} />
          <Button type="submit" variant="secondary">Search</Button>
        </form>
        {isLoading && <div style={{ padding: 18 }}><Loading /></div>}
        {error && <ErrorState error={error} onRetry={refetch} />}
        {data?.items.length === 0 && <Empty title="No users found" />}
        {data?.items.length > 0 && (
          <>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Name</th><th className="hide-sm">Email</th><th>Identity</th><th>Salary account</th><th className="hide-sm">Joined</th><th></th></tr></thead>
                <tbody>
                  {data.items.map((u: any) => (
                    <tr key={u.id} className="clickable" onClick={() => nav(`/admin/users/${u.id}`)}>
                      <td className="strong"><Link to={`/admin/users/${u.id}`}>{u.name}</Link></td>
                      <td className="hide-sm small">{u.email}</td>
                      <td><StatusBadge status={u.kycStatus} label={KYC_LABEL[u.kycStatus]} /></td>
                      <td><StatusBadge status={u.salaryAccountStatus} label={titleCase(u.salaryAccountStatus)} />{u.salaryAccountMasked && <div className="tiny muted mono">{u.salaryAccountMasked}</div>}</td>
                      <td className="hide-sm small">{dateTime(u.createdAt)}</td>
                      <td onClick={(e) => e.stopPropagation()}>
                        {u.payInEligible
                          ? <Link className="btn btn-secondary btn-sm" to={`/admin/payins/new?userId=${u.id}`}>Pay in</Link>
                          : <span className="tiny muted" title={u.payInIneligibleReason}>{u.payInIneligibleReason}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager page={page} pageSize={20} total={data.total} onPage={(p) => setParams({ ...(q ? { q } : {}), page: String(p) })} />
          </>
        )}
      </Card>
    </div>
  );
}

export function AdminUserDetailPage() {
  const { id } = useParams();
  const { data: d, isLoading, error, refetch } = useQuery({ queryKey: ['admin', 'user', id], queryFn: () => get(`/admin/users/${id}`) });
  if (isLoading) return <div className="page"><Card><Loading /></Card></div>;
  if (error || !d) return <div className="page"><ErrorState error={error} onRetry={refetch} /></div>;
  const p = d.profile;
  const eligible = p.kycStatus === 'approved' && d.salaryAccount?.status === 'active';
  return (
    <div className="page">
      <PageHeader
        back={{ to: '/admin/users', label: 'Users' }}
        title={p.name}
        subtitle={p.email}
        actions={eligible ? <Link className="btn btn-primary" to={`/admin/payins/new?userId=${p.id}`}>New test pay-in</Link> : <span className="small muted">Not eligible for pay-ins: {p.kycStatus !== 'approved' ? 'identity not verified' : 'salary account not active'}</span>}
      />
      <div className="grid grid-2">
        <Card title="Profile">
          <dl className="dl">
            <dt>Identity</dt><dd><StatusBadge status={p.kycStatus} label={KYC_LABEL[p.kycStatus]} /></dd>
            <dt>Country</dt><dd>{p.country ?? '—'}</dd>
            <dt>Phone</dt><dd className="mono">{p.phoneMasked ?? '—'}</dd>
            <dt>Expected payday</dt><dd>{p.expectedSalaryDay ? `Day ${p.expectedSalaryDay}` : '—'}</dd>
            <dt>Joined</dt><dd>{dateTime(p.createdAt)}</dd>
            <dt>Last sign-in</dt><dd>{dateTime(p.lastLoginAt)}</dd>
          </dl>
        </Card>
        <Card title="Salary account">
          {d.salaryAccount ? (
            <dl className="dl">
              <dt>Status</dt><dd><StatusBadge status={d.salaryAccount.status} label={titleCase(d.salaryAccount.status)} /></dd>
              <dt>Account</dt><dd className="mono">{d.salaryAccount.accountNumber ?? '—'}</dd>
              <dt>Bank</dt><dd>{d.salaryAccount.bankName ?? '—'}</dd>
              <dt>Balance</dt><dd>{money(d.salaryAccount.balance)}</dd>
            </dl>
          ) : <p className="small muted">Not provisioned.</p>}
        </Card>
      </div>
      <div className="grid grid-2 mt-3">
        <Card title={`Rules (${d.rules.length})`} flush>
          {d.rules.length === 0 ? <p className="small muted" style={{ padding: 18 }}>No rules.</p> : (
            <ul className="list" style={{ padding: '0 18px' }}>
              {d.rules.map((r: any) => (
                <li className="list-item" key={r.id}>
                  <span className="prio" style={{ width: 28, height: 28, fontSize: 12 }}>{r.priority}</span>
                  <span className="grow small"><span className="strong">{r.name}</span><span className="muted"> → {r.destinationName}</span></span>
                  <span className="small">{allocationLabel(r)}</span>
                  <StatusBadge status={r.status} />
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Destinations">
          <p className="small strong">Wallets</p>
          <ul className="list">{d.wallets.map((w: any) => <li className="list-item small" key={w.id}><span className="grow">{w.name}</span><span>{money(w.balance)}</span></li>)}</ul>
          {d.wallets.length === 0 && <p className="tiny muted">None</p>}
          <p className="small strong mt-2">Beneficiaries</p>
          <ul className="list">{d.beneficiaries.map((b: any) => <li className="list-item small" key={b.id}><span className="grow">{b.nickname ?? b.accountName}</span><span className="muted">{b.bankName}</span></li>)}</ul>
          {d.beneficiaries.length === 0 && <p className="tiny muted">None</p>}
        </Card>
      </div>
      <Card title="Salary payments" flush className="mt-3">
        <ReceiptsTable items={d.salaryReceipts} />
      </Card>
      <Card title="Split executions" flush className="mt-3">
        {d.executions.length === 0 ? <p className="small muted" style={{ padding: 18 }}>No splits yet.</p> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Date</th><th>Cycle</th><th className="right">Salary</th><th className="right">Allocated</th><th>Status</th></tr></thead>
              <tbody>
                {d.executions.map((e: any) => (
                  <tr key={e.id}>
                    <td><Link to={`/admin/splits/${e.id}`}>{dateTime(e.createdAt)}</Link></td>
                    <td>{cycleLabel(e.payCycle)}</td>
                    <td className="right">{money(e.salaryAmount)}</td>
                    <td className="right">{money(e.toWallets + e.toBeneficiaries)}</td>
                    <td><StatusBadge status={e.status} label={EXEC_LABEL[e.status]} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

function ReceiptsTable({ items, withUser }: { items: any[]; withUser?: boolean }) {
  if (!items.length) return <Empty title="No salary payments" />;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead><tr><th>Received</th>{withUser && <th>User</th>}<th className="right">Amount</th><th className="hide-sm">Source</th><th className="hide-sm">Provider reference</th><th>Cycle</th><th>Split</th></tr></thead>
        <tbody>
          {items.map((r) => (
            <tr key={r.id}>
              <td className="small nowrap">{dateTime(r.receivedAt)}</td>
              {withUser && <td><Link to={`/admin/users/${r.userId}`}>{r.userName}</Link></td>}
              <td className="right strong">{money(r.amount)}</td>
              <td className="hide-sm small">{r.source === 'admin_payin' ? 'Admin test pay-in' : 'Bank transfer'}</td>
              <td className="hide-sm mono">{r.providerReference}</td>
              <td className="small">{cycleLabel(r.payCycle)}</td>
              <td><StatusBadge status={r.splitStatus === 'split' ? 'success' : r.splitStatus === 'unsplit' ? 'pending' : 'neutral'} label={RECEIPT_LABEL[r.splitStatus] ?? titleCase(r.splitStatus)} />{r.splitNote && <div className="tiny muted">{r.splitNote}</div>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function AdminSalaryReceiptsPage() {
  const [params, setParams] = useSearchParams();
  const f = Object.fromEntries(params.entries());
  const page = Number(f.page ?? 1);
  const [search, setSearch] = useState(f.q ?? '');
  const query = qs({ ...f, page, pageSize: 25 });
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['admin', 'receipts', query], queryFn: () => get(`/admin/salary-receipts${query}`) });
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(params);
    if (v) n.set(k, v);
    else n.delete(k);
    n.delete('page');
    setParams(n);
  };
  return (
    <div className="page">
      <PageHeader title="Salary transactions" subtitle="Every salary payment received into a PaySplit account, and what happened to it." />
      <Card flush>
        <form className="filters" role="search" style={{ padding: '18px 18px 0' }} onSubmit={(e) => { e.preventDefault(); set('q', search); }}>
          <TextField label="Search" placeholder="User or reference" value={search} onChange={(e) => setSearch(e.target.value)} />
          <SelectField label="Split status" value={f.status ?? ''} onChange={(e) => set('status', e.target.value)} placeholder="All" options={Object.entries(RECEIPT_LABEL).map(([value, label]) => ({ value, label }))} />
          <TextField label="From" type="date" value={f.from ?? ''} onChange={(e) => set('from', e.target.value)} />
          <TextField label="To" type="date" value={f.to ?? ''} onChange={(e) => set('to', e.target.value)} />
          <Button type="submit" variant="secondary">Apply</Button>
        </form>
        {isLoading && <div style={{ padding: 18 }}><Loading /></div>}
        {error && <ErrorState error={error} onRetry={refetch} />}
        {data && <ReceiptsTable items={data.items} withUser />}
        {data?.total > 25 && <Pager page={page} pageSize={25} total={data.total} onPage={(p) => { const n = new URLSearchParams(params); n.set('page', String(p)); setParams(n); }} />}
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ pay-ins

export function AdminPayInsPage() {
  const [page, setPage] = useState(1);
  const nav = useNavigate();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['admin', 'payins', page], queryFn: () => get(`/admin/payins?page=${page}&pageSize=20`), refetchInterval: 10_000 });
  return (
    <div className="page">
      <PageHeader title="Test pay-ins" subtitle="Simulate an employer paying salary into a verified user’s salary account, using the provider’s test mode." actions={<Link className="btn btn-primary" to="/admin/payins/new">New test pay-in</Link>} />
      <Card flush>
        {isLoading && <div style={{ padding: 18 }}><Loading /></div>}
        {error && <ErrorState error={error} onRetry={refetch} />}
        {data?.items.length === 0 && <Empty title="No pay-ins yet" action={<Link className="btn btn-primary" to="/admin/payins/new">New test pay-in</Link>}>Only users with verified identity and an active salary account can receive one.</Empty>}
        {data?.items.length > 0 && (
          <>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Date</th><th>User</th><th className="right">Amount</th><th className="hide-sm">Reference</th><th>Payment</th><th>Split</th></tr></thead>
                <tbody>
                  {data.items.map((p: any) => (
                    <tr key={p.id} className="clickable" onClick={() => nav(`/admin/payins/${p.reference}`)}>
                      <td className="small nowrap"><Link to={`/admin/payins/${p.reference}`}>{dateTime(p.createdAt)}</Link><div className="tiny muted">by {p.adminName}</div></td>
                      <td>{p.userName}</td>
                      <td className="right strong">{money(p.amount)}</td>
                      <td className="hide-sm mono">{p.reference}</td>
                      <td><StatusBadge status={p.status === 'initiated' ? 'pending' : p.status} label={titleCase(p.status)} /></td>
                      <td>{p.executionStatus ? <StatusBadge status={p.executionStatus} label={EXEC_LABEL[p.executionStatus]} /> : <span className="tiny muted">—</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager page={page} pageSize={20} total={data.total} onPage={setPage} />
          </>
        )}
      </Card>
    </div>
  );
}

export function AdminNewPayInPage() {
  const [params] = useSearchParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [userId, setUserId] = useState(params.get('userId') ?? '');
  const [amount, setAmount] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [key, setKey] = useState(newIdempotencyKey);
  const users = useQuery({ queryKey: ['admin', 'users', 'eligible'], queryFn: () => get('/admin/users?pageSize=100') });
  const eligible = (users.data?.items ?? []).filter((u: any) => u.payInEligible);
  const selected = eligible.find((u: any) => u.id === userId);
  const kobo = amount ? toKobo(amount) : null;
  const create = useMutation({
    mutationFn: () => post('/admin/payins', { userId, amount: kobo }, { idempotencyKey: key }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['admin'] });
      if (r.checkoutUrl) window.location.assign(r.checkoutUrl);
      else nav(`/admin/payins/${r.reference}`);
    },
  });
  return (
    <div className="page" style={{ maxWidth: 680 }}>
      <PageHeader back={{ to: '/admin/payins', label: 'Test pay-ins' }} title="New test pay-in" subtitle="Credits salary into a user’s PaySplit account through the payment provider’s test mode. Their rules run as they would on payday." />
      <Card>
        {users.isLoading ? <Loading rows={2} /> : eligible.length === 0 ? (
          <Empty title="No eligible users">A user needs verified identity and an active salary account before they can receive a pay-in.</Empty>
        ) : (
          <form className="form" onSubmit={(e) => { e.preventDefault(); setKey(newIdempotencyKey()); setReviewing(true); }}>
            <SelectField label="User" value={userId} onChange={(e) => setUserId(e.target.value)} placeholder="Choose a verified user" required options={eligible.map((u: any) => ({ value: u.id, label: `${u.name} · ${u.email}` }))} hint="Only verified users with an active salary account are listed." />
            <TextField label="Salary amount" prefix="₦" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} error={amount && !kobo ? 'Enter a valid amount' : undefined} required />
            <div><Button type="submit" disabled={!selected || !kobo}>Review</Button></div>
          </form>
        )}
      </Card>
      <Modal
        title="Confirm test pay-in"
        open={reviewing}
        onClose={() => setReviewing(false)}
        footer={<><Button variant="secondary" onClick={() => setReviewing(false)}>Cancel</Button><Button loading={create.isPending} onClick={() => create.mutate()}>Confirm pay-in</Button></>}
      >
        {create.error && <div style={{ marginBottom: 12 }}><Alert tone="danger">{(create.error as Error).message}</Alert></div>}
        <dl className="dl">
          <dt>User</dt><dd>{selected?.name}</dd>
          <dt>Salary account</dt><dd className="mono">{selected?.salaryAccountMasked}</dd>
          <dt>Amount</dt><dd className="strong">{money(kobo)}</dd>
        </dl>
        <p className="small muted mt-2">You may be sent to the provider’s test checkout. Use its published test card; no real money moves.</p>
      </Modal>
    </div>
  );
}

export function AdminPayInDetailPage() {
  const { ref } = useParams();
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const { data: p, isLoading, error, refetch } = useQuery({
    queryKey: ['admin', 'payin', ref],
    queryFn: () => get(`/admin/payins/${ref}`),
    refetchInterval: (q) => {
      const d = q.state.data;
      if (!d) return false;
      const awaitingSplit = d.status === 'confirmed' && !d.execution && (!d.receipt || d.receipt.split_status === 'unsplit');
      return d.status === 'initiated' || awaitingSplit || d.execution?.status === 'pending' ? 3000 : false;
    },
  });
  // Returning from the provider's checkout: confirm now instead of waiting for the webhook.
  useEffect(() => {
    if (p?.status !== 'initiated' || confirming) return;
    setConfirming(true);
    post(`/admin/payins/${ref}/confirm`).catch(() => {}).finally(() => qc.invalidateQueries({ queryKey: ['admin', 'payin', ref] }));
  }, [p?.status, ref, confirming, qc]);
  if (isLoading) return <div className="page"><Card><Loading /></Card></div>;
  if (error || !p) return <div className="page"><ErrorState error={error} onRetry={refetch} /></div>;
  return (
    <div className="page">
      <PageHeader back={{ to: '/admin/payins', label: 'Test pay-ins' }} title={`Pay-in of ${money(p.amount)}`} subtitle={<>To {p.userName} · <span className="mono">{p.reference}</span></>} actions={<StatusBadge status={p.status === 'initiated' ? 'pending' : p.status} label={titleCase(p.status)} />} />
      {p.status === 'initiated' && (
        <div style={{ marginBottom: 16 }}>
          <Alert tone="info" title="Waiting for payment" action={p.checkoutUrl ? <a href={p.checkoutUrl}>Open checkout</a> : undefined}>
            This page checks with the provider and updates automatically once the payment is confirmed.
          </Alert>
        </div>
      )}
      {p.status === 'failed' && <div style={{ marginBottom: 16 }}><Alert tone="danger" title="Pay-in failed">{p.failureReason}</Alert></div>}
      {p.receipt && p.receipt.split_status !== 'split' && <div style={{ marginBottom: 16 }}><Alert tone="info" title={RECEIPT_LABEL[p.receipt.split_status]}>{p.receipt.split_note ?? 'This payment was received but not split automatically.'}</Alert></div>}
      {p.execution ? <AdminExecution execution={p.execution} /> : p.status === 'success' && <Card><Loading label="Running the user’s rules…" rows={2} /></Card>}
    </div>
  );
}

function AdminExecution({ execution: e }: { execution: any }) {
  return (
    <Card title="Split result" action={<Link className="small" to={`/admin/splits/${e.id}`}>Full breakdown</Link>}>
      <div className="row-between" style={{ marginBottom: 12 }}><span className="small muted">{dateTime(e.createdAt)}</span><StatusBadge status={e.status} label={EXEC_LABEL[e.status]} /></div>
      <ul className="list">
        {e.allocations.map((a: any) => (
          <li className="list-item small" key={a.id}>
            <span className="prio" style={{ width: 26, height: 26, fontSize: 12 }}>{a.priority}</span>
            <span className="grow">{a.ruleName} → {a.destinationName}</span>
            <span className="strong">{money(a.allocated)}</span>
            <StatusBadge status={a.status} />
          </li>
        ))}
      </ul>
      <div className="row-between mt-2 small"><span className="muted">Left in salary account</span><span className="strong">{money(e.remaining)}</span></div>
    </Card>
  );
}

export function AdminSplitPage() {
  return <SplitDetailPage admin />;
}

// ------------------------------------------------------------------ reconciliation + audit

export function AdminReconciliationPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['admin', 'recon'], queryFn: () => get('/admin/reconciliation') });
  const run = useMutation({ mutationFn: () => post('/admin/reconciliation/run'), onSuccess: (r) => { qc.invalidateQueries({ queryKey: ['admin'] }); toast(r.mismatches ? `${r.mismatches} mismatch(es) found` : 'All checks passed', r.mismatches ? 'error' : 'success'); } });
  const latest = data?.[0];
  return (
    <div className="page">
      <PageHeader title="Reconciliation" subtitle="Checks the ledger balances and compares our records with the payment provider. Runs automatically every hour." actions={<Button loading={run.isPending} onClick={() => run.mutate()}>Run now</Button>} />
      {isLoading && <Card><Loading /></Card>}
      {error && <ErrorState error={error} onRetry={refetch} />}
      {data?.length === 0 && <Card><Empty title="No runs yet" /></Card>}
      {latest && (
        <Card title={`Latest run · ${dateTime(latest.finished_at ?? latest.started_at)}`}>
          <ul className="list">
            {(latest.checks ?? []).map((c: any) => (
              <li className="list-item" key={c.name}>
                <span aria-hidden>{c.ok ? '✅' : '⚠️'}</span>
                <span className="grow"><span className="strong small">{c.name}</span><span className="small muted" style={{ display: 'block' }}>{c.detail}</span></span>
                <StatusBadge status={c.ok ? 'success' : 'failed'} label={c.ok ? 'OK' : 'Mismatch'} />
              </li>
            ))}
          </ul>
        </Card>
      )}
      {data?.length > 1 && (
        <Card title="History" flush className="mt-3">
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Finished</th><th>Checks</th><th>Result</th></tr></thead>
              <tbody>
                {data.map((r: any) => (
                  <tr key={r.id}><td className="small">{dateTime(r.finished_at)}</td><td className="small">{r.checks?.length ?? 0}</td><td><StatusBadge status={r.mismatches ? 'failed' : 'success'} label={r.mismatches ? `${r.mismatches} mismatches` : 'Passed'} /></td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}

export function AdminAuditPage() {
  const [page, setPage] = useState(1);
  const [action, setAction] = useState('');
  const [applied, setApplied] = useState('');
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['admin', 'audit', page, applied], queryFn: () => get(`/admin/audit${qs({ page, pageSize: 30, action: applied })}`) });
  return (
    <div className="page">
      <PageHeader title="Audit log" subtitle="Append-only record of sign-ins, verification, rule changes, money movement and admin actions." />
      <Card flush>
        <form className="filters" style={{ padding: '18px 18px 0' }} onSubmit={(e) => { e.preventDefault(); setApplied(action); setPage(1); }}>
          <TextField label="Action starts with" placeholder="e.g. rule. or admin." value={action} onChange={(e) => setAction(e.target.value)} />
          <Button type="submit" variant="secondary">Filter</Button>
        </form>
        {isLoading && <div style={{ padding: 18 }}><Loading /></div>}
        {error && <ErrorState error={error} onRetry={refetch} />}
        {data?.items.length === 0 && <Empty title="No entries" />}
        {data?.items.length > 0 && (
          <>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>When</th><th>Actor</th><th>Action</th><th className="hide-sm">Target</th><th className="hide-sm">Details</th></tr></thead>
                <tbody>
                  {data.items.map((l: any) => (
                    <tr key={l.id}>
                      <td className="small nowrap">{dateTime(l.createdAt)}</td>
                      <td className="small">{l.actor}<div className="tiny muted">{l.actorRole}{l.ip ? ` · ${l.ip}` : ''}</div></td>
                      <td className="mono">{l.action}</td>
                      <td className="hide-sm tiny mono">{l.targetType ? `${l.targetType}:${String(l.targetId ?? '').slice(0, 8)}` : '—'}</td>
                      <td className="hide-sm tiny mono" style={{ maxWidth: 320, wordBreak: 'break-all' }}>{l.metadata && Object.keys(l.metadata).length ? JSON.stringify(l.metadata) : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager page={page} pageSize={30} total={data.total} onPage={setPage} />
          </>
        )}
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ admin settings

export function AdminSettingsPage() {
  const { data: me } = useAdminMe();
  const qc = useQueryClient();
  const toast = useToast();
  const [profile, setProfile] = useState({ firstName: '', lastName: '', phone: '' });
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
  useEffect(() => { if (me) setProfile({ firstName: me.firstName, lastName: me.lastName, phone: me.phone ?? '' }); }, [me]);
  const saveProfile = useMutation({ mutationFn: () => patch('/admin/me', { firstName: profile.firstName, lastName: profile.lastName, ...(profile.phone ? { phone: profile.phone } : {}) }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['admin-me'] }); toast('Profile saved', 'success'); } });
  const changePw = useMutation({ mutationFn: () => post('/admin/auth/change-password', pw), onSuccess: () => { toast('Password changed', 'success'); setPw({ currentPassword: '', newPassword: '', confirmPassword: '' }); } });
  if (!me) return <Loading />;
  const fe = fieldErrors(saveProfile.error);
  return (
    <div className="page" style={{ maxWidth: 760 }}>
      <PageHeader title="Admin settings" />
      <div className="stack">
        <Card title="Profile">
          <form className="form" onSubmit={(e) => { e.preventDefault(); saveProfile.mutate(); }}>
            {saveProfile.error && !Object.keys(fe).length && <Alert tone="danger">{(saveProfile.error as Error).message}</Alert>}
            <div className="form-row">
              <TextField label="First name" value={profile.firstName} onChange={(e) => setProfile({ ...profile, firstName: e.target.value })} error={fe.firstName} />
              <TextField label="Last name" value={profile.lastName} onChange={(e) => setProfile({ ...profile, lastName: e.target.value })} error={fe.lastName} />
            </div>
            <TextField label="Email" value={me.email} disabled />
            <TextField label="Phone" type="tel" value={profile.phone} onChange={(e) => setProfile({ ...profile, phone: e.target.value })} error={fe.phone} placeholder="+2348012345678" />
            <div><Button type="submit" loading={saveProfile.isPending}>Save</Button></div>
          </form>
        </Card>
        <Card title="Change password">
          <form className="form" onSubmit={(e) => { e.preventDefault(); changePw.mutate(); }}>
            {changePw.error && <Alert tone="danger">{(changePw.error as Error).message}</Alert>}
            <TextField label="Current password" type="password" autoComplete="current-password" value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} required />
            <TextField label="New password" type="password" autoComplete="new-password" value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} required />
            <TextField label="Confirm new password" type="password" autoComplete="new-password" value={pw.confirmPassword} onChange={(e) => setPw({ ...pw, confirmPassword: e.target.value })} required />
            <div><Button type="submit" loading={changePw.isPending} disabled={!pw.currentPassword || !pw.newPassword || pw.newPassword !== pw.confirmPassword}>Update password</Button></div>
          </form>
        </Card>
      </div>
    </div>
  );
}
