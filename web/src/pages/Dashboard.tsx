import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../api/client';
import { useMeta } from '../api/session';
import { Alert, Button, Card, CopyButton, Donut, ErrorState, Loading, PALETTE, PairBars, Progress, StatusBadge, useToast } from '../components/ui';
import { KycPrompt, RunNowButton, TxList } from '../components/shared';
import { cycleLabel, dateTime, greeting, money, moneyShort, titleCase, EXEC_LABEL } from '../lib/format';
import { useState } from 'react';

const WALLET_ICON: Record<string, string> = { savings: '🏦', emergency: '🛟', rent: '🏠', bills: '🧾', education: '🎓', travel: '✈️', investment: '📈', other: '💼' };

export function DashboardPage() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['dashboard'], queryFn: () => get('/dashboard'), refetchInterval: 15_000 });
  const rules = useQuery({ queryKey: ['rules', 'active'], queryFn: () => get('/rules?status=active') });

  if (isLoading) return <><div className="hero"><div className="hero-inner"><div style={{ height: 60 }} /></div></div><div className="page"><Card><Loading /></Card></div></>;
  if (error || !data) return <div className="page"><ErrorState error={error} onRetry={refetch} /></div>;
  const d = data;
  const o = d.onboarding;
  const acct = d.salaryAccount;
  const salaryBalance = acct?.balance ?? 0;

  const segments = [
    { label: 'Wallets', value: d.period.allocatedToWallets, color: PALETTE[1] },
    { label: 'Beneficiaries', value: d.period.sentToBeneficiaries, color: PALETTE[0] },
    { label: 'Pending', value: d.period.pendingTransfers, color: '#d97706' },
    { label: 'Remaining', value: Math.max(0, d.period.salaryReceived - d.period.totalAllocated - d.period.pendingTransfers), color: '#cbd5e1' },
  ];

  return (
    <>
      <div className="hero">
        <div className="hero-inner">
          <div>
            <h1>{greeting()}, {d.user.firstName}!</h1>
            <p>{new Intl.DateTimeFormat('en-NG', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Lagos' }).format(new Date())}</p>
          </div>
          <div className="row wrap">
            {d.runNowAvailable && <RunNowButton variant="on-dark" />}
            <Link to="/transactions#statements" className="btn btn-on-dark">Export statement</Link>
            <Link to="/rules/new" className="btn btn-primary">+ Create rule</Link>
          </div>
        </div>
      </div>

      <div className="page stack">
        <OnboardingPrompts d={d} />

        <div className="grid grid-4">
          <Card>
            <div className="stat">
              <span className="stat-label">Salary received</span>
              <span className="stat-value">{moneyShort(d.period.salaryReceived)}</span>
              <span className="stat-sub">{cycleLabel(d.period.label)} pay cycle</span>
            </div>
          </Card>
          <Card>
            <div className="stat">
              <span className="stat-label">Allocated this cycle</span>
              <span className="stat-value">{moneyShort(d.period.totalAllocated)}</span>
              <span className="stat-sub">{money(d.period.allocatedToWallets)} to wallets · {money(d.period.sentToBeneficiaries)} sent</span>
            </div>
          </Card>
          <Card>
            <div className="stat">
              <span className="stat-label">Total in wallets</span>
              <span className="stat-value">{moneyShort(d.walletTotal)}</span>
              <span className="stat-sub">Across {d.wallets.length} wallet{d.wallets.length === 1 ? '' : 's'}</span>
            </div>
          </Card>
          <Card>
            <div className="stat">
              <span className="stat-label">Next expected salary</span>
              {d.expectedSalary ? (
                <>
                  <span className="stat-value" style={{ fontSize: 22 }}>{new Intl.DateTimeFormat('en-NG', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${d.expectedSalary.date}T00:00:00Z`))}</span>
                  <span className="stat-sub">
                    {d.expectedSalary.status === 'awaited' ? <StatusBadge status="pending" label="Salary awaited" /> : d.expectedSalary.status === 'received_this_cycle' ? <StatusBadge status="success" label="Received this cycle" /> : <StatusBadge status="in_progress" label="Expected (estimate)" />}
                  </span>
                </>
              ) : (
                <>
                  <span className="stat-value" style={{ fontSize: 20 }}>Not set</span>
                  <Link to="/settings" className="small">Set your salary day</Link>
                </>
              )}
            </div>
          </Card>
        </div>

        <div className="grid grid-main">
          <div className="stack">
            <Card title="Salary vs allocation" action={<span className="small muted">Last 6 pay cycles</span>}>
              {d.trend.length ? (
                <PairBars data={d.trend.map((t: any) => ({ label: cycleLabel(t.cycle).split(' ')[0].slice(0, 3), a: t.received, b: t.allocated }))} labels={['Salary received', 'Allocated by rules']} colors={['#1a85dc', '#0b1b2e']} />
              ) : (
                <p className="muted small">Your salary history will chart here after your first payday on PaySplit.</p>
              )}
            </Card>

            <Card title="Recent activity" action={<Link to="/transactions">See all</Link>}>
              <TxList items={d.recentTransactions} empty={<p className="muted small">No transactions yet. When salary lands in your PaySplit account it appears here, followed by each allocation.</p>} />
            </Card>

            {d.lastExecution && (
              <Card title="Last split" action={<Link to={`/splits/${d.lastExecution.id}`}>View breakdown</Link>}>
                <div className="row-between">
                  <div>
                    <div className="strong">{money(d.lastExecution.base_amount)} split {d.lastExecution.trigger === 'automatic' ? 'automatically' : 'manually'}</div>
                    <div className="small muted">{dateTime(d.lastExecution.created_at)} · {d.lastExecution.reference}</div>
                  </div>
                  <StatusBadge status={d.lastExecution.status} label={EXEC_LABEL[d.lastExecution.status]} />
                </div>
              </Card>
            )}
          </div>

          <div className="stack">
            <SalaryAccountCard acct={acct} kycStatus={o.kycStatus} />

            <Card title="Salary partition" action={<Link to="/splits">History</Link>}>
              <div className="row" style={{ justifyContent: 'center' }}>
                <Donut
                  segments={segments}
                  center={
                    <>
                      <div className="tiny muted">In salary account</div>
                      <div className="strong" style={{ fontSize: 20 }}>{moneyShort(salaryBalance)}</div>
                    </>
                  }
                />
              </div>
              <div className="legend mt-2" style={{ justifyContent: 'center' }}>
                {segments.map((s) => <span key={s.label}><i style={{ background: s.color }} />{s.label} {moneyShort(s.value)}</span>)}
              </div>
              {rules.data && rules.data.length === 0 && <p className="small muted mt-2" style={{ textAlign: 'center' }}>No active rules. <Link to="/rules/new">Create one</Link></p>}
            </Card>

            <Card title="Wallets" action={<Link to="/wallets">Manage</Link>}>
              {d.wallets.length === 0 ? (
                <div className="stack" style={{ gap: 10 }}>
                  <p className="small muted">Create a wallet for savings, rent or any goal, then point a split rule at it.</p>
                  <Link to="/wallets?new=1" className="btn btn-secondary btn-sm">Create a wallet</Link>
                </div>
              ) : (
                <div className="stack" style={{ gap: 10 }}>
                  {d.wallets.slice(0, 4).map((w: any, i: number) => (
                    <Link key={w.id} to={`/wallets/${w.id}`} className={`wallet-tile tone-${i % 5}`}>
                      <span className="ico" aria-hidden>{WALLET_ICON[w.category] ?? '💼'}</span>
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <span className="strong truncate" style={{ display: 'block' }}>{w.name}</span>
                        <span className="tiny muted">{titleCase(w.category)}{w.targetAmount ? ` · ${Math.round((w.targetProgress ?? 0) * 100)}% of ${moneyShort(w.targetAmount)}` : ''}</span>
                        {w.targetAmount && <Progress value={w.targetProgress ?? 0} label={`${w.name} target progress`} />}
                      </span>
                      <span className="strong">{moneyShort(w.balance)}</span>
                    </Link>
                  ))}
                </div>
              )}
            </Card>
          </div>
        </div>
      </div>
    </>
  );
}

function OnboardingPrompts({ d }: { d: any }) {
  const o = d.onboarding;
  if (!o.profileComplete) {
    return <Alert tone="info" title="Finish setting up" action={<Link className="btn btn-primary btn-sm" to="/onboarding">Continue</Link>}>Add your country and phone number, then verify your identity to get your salary account.</Alert>;
  }
  if (o.kycStatus !== 'approved') return <KycPrompt status={o.kycStatus} />;
  const todo = [
    !o.salaryDaySet && { to: '/settings', label: 'Set your expected salary day' },
    !o.hasWallet && { to: '/wallets?new=1', label: 'Create a savings wallet' },
    !o.hasActiveRule && { to: '/rules/new', label: 'Create and activate a split rule' },
  ].filter(Boolean) as { to: string; label: string }[];
  if (!todo.length) return null;
  return (
    <Alert tone="info" title="A few more steps to automate your payday">
      <span className="row wrap" style={{ gap: 14 }}>{todo.map((t) => <Link key={t.to} to={t.to}>{t.label} →</Link>)}</span>
    </Alert>
  );
}

function SalaryAccountCard({ acct, kycStatus }: { acct: any; kycStatus: string }) {
  const { data: meta } = useMeta();
  const qc = useQueryClient();
  const toast = useToast();
  const retry = useMutation({ mutationFn: () => post('/salary-account/retry'), onSuccess: () => { toast('Retrying account setup…'); setTimeout(() => qc.invalidateQueries(), 2500); } });
  const [amount, setAmount] = useState('600000');
  const sim = useMutation({
    mutationFn: () => post('/dev/simulate-salary', { amount: Number(amount) * 100 }),
    onSuccess: () => { toast('Salary payment sent. Watch it split in a moment.', 'success'); [2000, 4500, 8000, 12000].forEach((ms) => setTimeout(() => qc.invalidateQueries(), ms)); },
  });

  return (
    <section className="card card-dark" aria-labelledby="salary-acct-title">
      <div className="row-between">
        <h2 id="salary-acct-title" style={{ fontSize: 15 }}>Salary account</h2>
        {acct && <StatusBadge status={acct.status} />}
      </div>
      {!acct && kycStatus !== 'approved' && <p className="small muted mt-2">Your dedicated account number appears here once your identity is verified.</p>}
      {acct?.status === 'pending' && <p className="small muted mt-2" role="status">We’re creating your account with our banking partner. This usually takes a few seconds.</p>}
      {acct?.status === 'failed' && (
        <div className="mt-2 stack" style={{ gap: 10 }}>
          <p className="small">{acct.failureReason}</p>
          <Button variant="on-dark" size="sm" onClick={() => retry.mutate()} loading={retry.isPending}>Retry setup</Button>
        </div>
      )}
      {acct?.status === 'active' && (
        <>
          <div className="mt-2 tiny muted">Account number</div>
          <div className="row-between">
            <span style={{ fontSize: 26, fontWeight: 700, letterSpacing: '.04em' }} className="mono">{acct.accountNumber}</span>
            <CopyButton text={`${acct.accountName}\n${acct.accountNumber}\n${acct.bankName}`} label="Copy details" />
          </div>
          <div className="grid grid-2 mt-2" style={{ gap: 10 }}>
            <div><div className="tiny muted">Account name</div><div className="small strong">{acct.accountName}</div></div>
            <div><div className="tiny muted">Bank</div><div className="small strong">{acct.bankName}</div></div>
          </div>
          <div className="row-between mt-2" style={{ borderTop: '1px solid rgba(255,255,255,.12)', paddingTop: 12 }}>
            <span className="small muted">Available balance</span>
            <span className="strong">{money(acct.balance)}</span>
          </div>
          {acct.pendingOutgoing > 0 && <div className="tiny muted mt-1">{money(acct.pendingOutgoing)} held for transfers awaiting bank confirmation</div>}
          <p className="tiny muted mt-2">Give these details to your employer. Salary paid here is split automatically by your active rules.</p>
          {meta?.providers.paymentsSimulated && (
            <form className="row mt-2" onSubmit={(e) => { e.preventDefault(); sim.mutate(); }}>
              <label className="sr-only" htmlFor="sim-amt">Simulated salary amount in naira</label>
              <input id="sim-amt" className="input" style={{ background: 'rgba(255,255,255,.08)', color: '#fff', borderColor: 'rgba(255,255,255,.2)' }} inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} />
              <Button variant="on-dark" size="sm" type="submit" loading={sim.isPending}>Simulate salary</Button>
            </form>
          )}
        </>
      )}
    </section>
  );
}
