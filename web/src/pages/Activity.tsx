import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import { get, post, qs } from '../api/client';
import { Alert, Button, Card, Empty, ErrorState, Icon, Loading, PageHeader, Pager, SearchBox, Segmented, SelectField, StatusBadge, TextField } from '../components/ui';
import { RunNowButton, SKIP_REASON, TxAmount, TxTable } from '../components/shared';
import { cycleLabel, dateTime, downloadUrl, money, pct, titleCase, TX_TYPE, EXEC_LABEL } from '../lib/format';

// ------------------------------------------------------------------ split history

export function SplitsPage() {
  const [page, setPage] = useState(1);
  const nav = useNavigate();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['splits', page], queryFn: () => get(`/splits?page=${page}&pageSize=15`), refetchInterval: 15_000 });
  const dash = useQuery({ queryKey: ['dashboard'], queryFn: () => get('/dashboard') });
  return (
    <div className="page">
      <PageHeader title="Split History" actions={dash.data?.runNowAvailable ? <RunNowButton /> : undefined} />
      {dash.data?.runNowAvailable && <div><Alert tone="info" title="Unsplit salary available">A salary payment hasn’t been split yet (for example a second payment this month). Use Run split now to review and split it.</Alert></div>}
      <Card>
        {isLoading && <div style={{ padding: 18 }}><Loading /></div>}
        {error && <ErrorState error={error} onRetry={refetch} />}
        {data?.items.length === 0 && <Empty icon="🧾" title="No splits yet">When salary arrives in your PaySplit account, your active rules run and the result shows up here.</Empty>}
        {data?.items.length > 0 && (
          <>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Date</th><th>Cycle</th><th className="right">Salary</th><th className="right hide-sm">To wallets</th><th className="right hide-sm">To beneficiaries</th><th className="right">Remaining</th><th>Status</th></tr></thead>
                <tbody>
                  {data.items.map((e: any) => (
                    <tr key={e.id} className="clickable" onClick={() => nav(`/splits/${e.id}`)}>
                      <td><Link to={`/splits/${e.id}`}>{dateTime(e.createdAt)}</Link><div className="tiny muted">{e.trigger === 'automatic' ? 'Automatic' : e.trigger === 'manual' ? 'Run Now' : 'Admin test'}</div></td>
                      <td>{cycleLabel(e.payCycle)}</td>
                      <td className="right strong">{money(e.salaryAmount)}</td>
                      <td className="right hide-sm">{money(e.toWallets)}</td>
                      <td className="right hide-sm">{money(e.toBeneficiaries)}{e.pending > 0 && <div className="tiny" style={{ color: 'var(--warning)' }}>{money(e.pending)} pending</div>}</td>
                      <td className="right">{money(e.remaining)}</td>
                      <td><StatusBadge status={e.status} label={EXEC_LABEL[e.status]} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager page={page} pageSize={15} total={data.total} onPage={setPage} />
          </>
        )}
      </Card>
    </div>
  );
}

export function SplitDetailPage({ admin }: { admin?: boolean }) {
  const { id } = useParams();
  const { data: e, isLoading, error, refetch } = useQuery({
    queryKey: ['split', id, admin],
    queryFn: () => get(admin ? `/admin/splits/${id}` : `/splits/${id}`),
    refetchInterval: (q) => (q.state.data?.status === 'pending' ? 4000 : false),
  });
  if (isLoading) return <div className="page"><Card><Loading /></Card></div>;
  if (error || !e) return <div className="page"><ErrorState error={error} onRetry={refetch} /></div>;
  return (
    <div className="page">
      <PageHeader
        back={admin ? undefined : { to: '/splits', label: 'Split History' }}
        title={`Split of ${money(e.salaryAmount)}`}
        subtitle={<>{dateTime(e.createdAt)} · {e.trigger === 'automatic' ? 'Automatic' : e.trigger === 'manual' ? 'Run Now' : 'Admin test pay-in'} · <span className="mono">{e.reference}</span></>}
        actions={<StatusBadge status={e.status} label={EXEC_LABEL[e.status]} />}
      />
      {e.status === 'pending' && <div><Alert tone="info" title="Waiting for bank confirmation">Some transfers are still being confirmed. This page updates automatically.</Alert></div>}
      <div className="grid grid-4" style={{ marginBottom: 18 }}>
        <Card><div className="stat"><span className="stat-label">Salary used</span><span className="stat-value" style={{ fontSize: 20 }}>{money(e.available)}</span>{e.available < e.salaryAmount && <span className="stat-sub">of {money(e.salaryAmount)} received</span>}</div></Card>
        <Card><div className="stat"><span className="stat-label">To wallets</span><span className="stat-value" style={{ fontSize: 20 }}>{money(e.toWallets)}</span></div></Card>
        <Card><div className="stat"><span className="stat-label">To beneficiaries</span><span className="stat-value" style={{ fontSize: 20 }}>{money(e.toBeneficiaries)}</span>{e.pending > 0 && <span className="stat-sub">{money(e.pending)} pending</span>}</div></Card>
        <Card><div className="stat"><span className="stat-label">Left in salary account</span><span className="stat-value" style={{ fontSize: 20 }}>{money(e.remaining)}</span></div></Card>
      </div>
      <Card title="Breakdown" flush>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Priority</th><th>Rule</th><th>Destination</th><th className="right">Requested</th><th className="right">Allocated</th><th>Status</th></tr></thead>
            <tbody>
              {e.allocations.map((a: any) => (
                <tr key={a.id}>
                  <td><span className="prio" style={{ width: 30, height: 30, fontSize: 13 }}>{a.priority}</span></td>
                  <td className="strong">{a.ruleName}<div className="tiny muted">{a.method === 'fixed' ? 'Fixed' : `${pct(a.percentBp)} of salary`}</div></td>
                  <td>{a.destinationName}<div className="tiny muted">{a.destinationType === 'wallet' ? 'Wallet' : 'Beneficiary'}</div></td>
                  <td className="right">{money(a.requested)}<div className="tiny muted">{money(a.availableBefore)} available</div></td>
                  <td className="right strong">{money(a.allocated)}</td>
                  <td>
                    <StatusBadge status={a.status} label={a.status === 'skipped' ? SKIP_REASON[a.skipReason] : a.transactionStatus === 'retrying' ? 'Retrying' : undefined} />
                    {a.failureReason && <div className="tiny" style={{ color: 'var(--danger)' }}>{a.failureReason}</div>}
                    {['failed', 'reversed'].includes(a.status) && <div className="tiny muted">Returned to salary account</div>}
                    {a.transactionId && !admin && <div><Link className="tiny" to={`/transactions/${a.transactionId}`}>View transaction</Link></div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ transactions

export function TransactionsPage() {
  const [params, setParams] = useSearchParams();
  const f = Object.fromEntries(params.entries());
  const page = Number(f.page ?? 1);
  const { focus: _focus, ...apiFilters } = f;
  const query = qs({ ...apiFilters, page, pageSize: 10 });
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['transactions', query], queryFn: () => get(`/transactions${query}`) });
  const [more, setMore] = useState(Boolean(f.status || f.from || f.to || f.walletId || f.beneficiaryId));
  const wallets = useQuery({ queryKey: ['wallets'], queryFn: () => get('/wallets'), enabled: more });
  const bens = useQuery({ queryKey: ['beneficiaries'], queryFn: () => get('/beneficiaries'), enabled: more });
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    next.delete('page');
    next.delete('focus');
    setParams(next);
  };
  const [search, setSearch] = useState(f.q ?? '');
  const searchRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (f.focus === 'search') searchRef.current?.querySelector('input')?.focus(); }, [f.focus]);
  const typeTab = f.type === 'wallet_allocation' ? 'wallet' : f.type === 'beneficiary_transfer' ? 'beneficiary' : f.type ? 'other' : 'all';
  const filtered = Boolean(f.q || f.type || f.status || f.from || f.to || f.walletId || f.beneficiaryId);
  return (
    <div className="page">
      <PageHeader title="Transactions" actions={<a href="#statements" className="btn btn-primary"><Icon name="download" size={15} /> Export Statement CSV</a>} />
      <Card>
        <div className="toolbar">
          <h2>Transaction &amp; Splits History</h2>
          <div className="tools">
            <div ref={searchRef}><SearchBox value={search} onChange={setSearch} onSubmit={() => set('q', search)} label="Search by reference or description" /></div>
            <Segmented
              label="Filter by type"
              value={typeTab as any}
              onChange={(v: string) => set('type', v === 'wallet' ? 'wallet_allocation' : v === 'beneficiary' ? 'beneficiary_transfer' : '')}
              options={[{ value: 'all', label: 'All' }, { value: 'wallet', label: 'Wallet' }, { value: 'beneficiary', label: 'Beneficiary' }]}
            />
            <Button variant="secondary" size="sm" onClick={() => setMore((m) => !m)} aria-expanded={more}>Filters</Button>
          </div>
        </div>
        {more && (
          <div className="filters inset">
            <SelectField label="Type" value={f.type ?? ''} onChange={(e) => set('type', e.target.value)} placeholder="All types" options={Object.entries(TX_TYPE).map(([v, l]) => ({ value: v, label: l }))} />
            <SelectField label="Status" value={f.status ?? ''} onChange={(e) => set('status', e.target.value)} placeholder="All statuses" options={['success', 'pending', 'retrying', 'failed', 'reversed'].map((s) => ({ value: s, label: titleCase(s) }))} />
            <SelectField label="Wallet" value={f.walletId ?? ''} onChange={(e) => set('walletId', e.target.value)} placeholder="All wallets" options={(wallets.data ?? []).map((w: any) => ({ value: w.id, label: w.name }))} />
            <SelectField label="Beneficiary" value={f.beneficiaryId ?? ''} onChange={(e) => set('beneficiaryId', e.target.value)} placeholder="All beneficiaries" options={(bens.data ?? []).map((x: any) => ({ value: x.id, label: x.name }))} />
            <TextField label="From" type="date" value={f.from ?? ''} onChange={(e) => set('from', e.target.value)} />
            <TextField label="To" type="date" value={f.to ?? ''} onChange={(e) => set('to', e.target.value)} />
            {filtered && <Button type="button" variant="ghost" onClick={() => { setSearch(''); setParams({}); }}>Clear all</Button>}
          </div>
        )}
        {(f.walletId || f.beneficiaryId) && <p className="small muted" style={{ marginBottom: 12 }}>Filtered to one {f.walletId ? 'wallet' : 'beneficiary'}. <button className="link-btn" onClick={() => setParams({})}>Show all</button></p>}
        {isLoading && <div className="inset"><Loading /></div>}
        {error && <ErrorState error={error} onRetry={refetch} />}
        {data?.items.length === 0 && <div className="inset"><Empty icon="🔎" title={filtered ? 'No matching transactions' : 'No transactions yet'}>{filtered ? 'Try different filters.' : 'Salary payments and every allocation from them will be listed here.'}</Empty></div>}
        {data?.items.length > 0 && (
          <>
            <TxTable items={data.items} />
            <Pager page={page} pageSize={10} total={data.total} noun="activity entries" onPage={(p) => { const n = new URLSearchParams(params); n.set('page', String(p)); setParams(n); }} />
          </>
        )}
      </Card>
      <Statements />
    </div>
  );
}

function Statements() {
  const today = new Date().toISOString().slice(0, 10);
  const monthStart = `${today.slice(0, 8)}01`;
  const [from, setFrom] = useState(monthStart);
  const [to, setTo] = useState(today);
  const invalid = from > to;
  return (
    <section id="statements">
      <Card title="Download a statement">
        <div className="filters" style={{ marginBottom: 0 }}>
          <TextField label="From" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} error={invalid ? 'Start must be before end' : undefined} />
          <TextField label="To" type="date" value={to} max={today} onChange={(e) => setTo(e.target.value)} />
          <Button variant="secondary" disabled={invalid} onClick={() => downloadUrl(`/statements.csv?from=${from}&to=${to}`)}>Download CSV</Button>
          <Button variant="secondary" disabled={invalid} onClick={() => downloadUrl(`/statements.pdf?from=${from}&to=${to}`)}>Download PDF</Button>
        </div>
        <p className="tiny muted mt-2">Statements list every movement in the period with totals that reconcile to your transaction records.</p>
      </Card>
    </section>
  );
}

export function TransactionDetailPage() {
  const { id } = useParams();
  const { data: t, isLoading, error, refetch } = useQuery({ queryKey: ['transaction', id], queryFn: () => get(`/transactions/${id}`), refetchInterval: (q) => (['pending', 'retrying'].includes(q.state.data?.status) ? 4000 : false) });
  if (isLoading) return <div className="page"><Card><Loading /></Card></div>;
  if (error || !t) return <div className="page"><ErrorState error={error} onRetry={refetch} /></div>;
  return (
    <div className="page">
      <PageHeader
        back={{ to: '/transactions', label: 'Transactions' }}
        title={t.description}
        subtitle={TX_TYPE[t.type]}
        actions={t.receiptAvailable && <Button variant="secondary" onClick={() => downloadUrl(`/transactions/${t.id}/receipt.pdf`)}>Download receipt</Button>}
      />
      {t.status === 'retrying' && <div><Alert tone="warning" title="Confirming with the bank">The bank didn’t respond in time. We check the transfer’s real status before any retry, so it can never be paid twice.</Alert></div>}
      {t.status === 'pending' && <div><Alert tone="info" title="Awaiting confirmation">The funds are held for this transfer while the bank confirms it.</Alert></div>}
      {t.status === 'failed' && <div><Alert tone="danger" title="Transfer failed">{t.failureReason} The money was returned to your salary account.</Alert></div>}
      {t.status === 'reversed' && <div><Alert tone="warning" title="Transfer reversed">{t.failureReason ?? 'The bank reversed this transfer.'} The money was returned to your salary account.</Alert></div>}
      <div className="grid grid-main">
        <Card>
          <div className="row-between" style={{ marginBottom: 16 }}>
            <span style={{ fontSize: 28, fontWeight: 700 }}><TxAmount t={t} /></span>
            <StatusBadge status={t.status} />
          </div>
          <dl className="dl">
            <dt>Reference</dt><dd className="mono">{t.reference}</dd>
            <dt>Date</dt><dd>{dateTime(t.createdAt)}</dd>
            {t.completedAt && <><dt>Completed</dt><dd>{dateTime(t.completedAt)}</dd></>}
            <dt>From</dt><dd>{t.source}</dd>
            <dt>To</dt><dd>{t.destination}</dd>
            <dt>Fee</dt><dd>{money(t.fee)}</dd>
            {t.ruleName && <><dt>Split rule</dt><dd><Link to={`/rules/${t.ruleId}`}>{t.ruleName}</Link></dd></>}
            {t.executionId && <><dt>Split execution</dt><dd><Link to={`/splits/${t.executionId}`} className="mono">{t.executionReference}</Link></dd></>}
            {t.providerReference && <><dt>Provider reference</dt><dd className="mono">{t.providerReference}</dd></>}
            {t.type === 'beneficiary_transfer' && <><dt>Attempts</dt><dd>{t.attempts}</dd></>}
          </dl>
        </Card>
        <Card title="Ledger entries">
          <p className="tiny muted" style={{ marginBottom: 10 }}>Double-entry record of this movement. Every entry balances.</p>
          <ul className="list">
            {t.ledger.map((l: any, i: number) => (
              <li key={i} className="list-item" style={{ padding: '8px 0' }}>
                <span className={`badge ${l.direction === 'debit' ? 'badge-neutral' : 'badge-info'} plain`} style={{ width: 52, justifyContent: 'center' }}>{l.direction === 'debit' ? 'Dr' : 'Cr'}</span>
                <span className="grow small">{l.account}<div className="tiny muted">{titleCase(l.kind)}</div></span>
                <span className="small strong">{money(l.amount)}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ notifications

export function NotificationsPage() {
  const [page, setPage] = useState(1);
  const [unread, setUnread] = useState(false);
  const qc = useQueryClient();
  const nav = useNavigate();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['notifications', page, unread], queryFn: () => get(`/notifications?page=${page}&pageSize=20${unread ? '&unread=true' : ''}`) });
  const readAll = useMutation({ mutationFn: () => post('/notifications/read-all'), onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }) });
  return (
    <div className="page">
      <PageHeader title="Notifications" actions={<><Button variant="secondary" onClick={() => { setUnread((u) => !u); setPage(1); }}>{unread ? 'Show all' : 'Unread only'}</Button><Button variant="secondary" onClick={() => readAll.mutate()} disabled={!data?.unread}>Mark all read</Button></>} />
      <Card>
        {isLoading && <div style={{ padding: 18 }}><Loading /></div>}
        {error && <ErrorState error={error} onRetry={refetch} />}
        {data?.items.length === 0 && <Empty icon="🔔" title="Nothing here">We’ll notify you about salary, splits, transfers and security events.</Empty>}
        {data?.items.map((n: any) => (
          <div key={n.id} className={`notif ${n.read ? '' : 'unread'}`}>
            <span aria-hidden>{n.severity === 'success' ? '✅' : n.severity === 'error' ? '⛔' : n.severity === 'warning' ? '⚠️' : '🔔'}</span>
            <div style={{ flex: 1 }}>
              <div className="row-between"><span className="strong">{n.title}</span><span className="tiny muted nowrap">{dateTime(n.createdAt)}</span></div>
              <p className="small muted">{n.body}</p>
              <div className="row mt-1">
                {n.link && <button className="link-btn small" onClick={() => { post(`/notifications/${n.id}/read`); nav(n.link); }}>Open</button>}
                {n.emailStatus === 'sent' && <span className="tiny muted">Emailed</span>}
              </div>
            </div>
          </div>
        ))}
        {data?.total > 20 && <Pager page={page} pageSize={20} total={data.total} onPage={setPage} />}
      </Card>
    </div>
  );
}
