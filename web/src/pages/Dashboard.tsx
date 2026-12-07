import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../api/client';
import { useMeta } from '../api/session';
import { Alert, Button, Card, CopyButton, Donut, ErrorState, Icon, Loading, Modal, SearchBox, Segmented, StatusBadge, useToast } from '../components/ui';
import { KycPrompt, RunNowButton, TxTable } from '../components/shared';
import { cycleLabel, greeting, money, moneyCompact, moneyShort, titleCase } from '../lib/format';

export const WALLET_ICON: Record<string, string> = { savings: '🏦', emergency: '🛟', rent: '🏠', bills: '🧾', education: '🎓', travel: '✈️', investment: '📈', other: '💼' };

const BLUE = '#2c9cf0';
const BLACK = '#0a0a0a';

export function DashboardPage() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['dashboard'], queryFn: () => get('/dashboard'), refetchInterval: 15_000 });
  const notes = useQuery({ queryKey: ['notifications', 'hero'], queryFn: () => get('/notifications?pageSize=4'), refetchInterval: 20_000 });
  const [acctOpen, setAcctOpen] = useState(false);

  if (isLoading) return <><Hero name="" /><div className="dash"><Card className="white"><Loading /></Card></div></>;
  if (error || !data) return <div className="dash"><ErrorState error={error} onRetry={refetch} /></div>;
  const d = data;
  const acct = d.salaryAccount;

  return (
    <>
      <Hero
        name={d.user.firstName}
        notes={notes.data?.items ?? []}
        actions={
          <>
            {d.runNowAvailable && <RunNowButton variant="on-dark" label="Run split now" />}
            <Link to="/transactions#statements" className="btn btn-on-dark">Export <Icon name="export" size={15} /></Link>
            <Link to="/wallets?new=1" className="btn btn-primary"><Icon name="plus" size={15} /> Create Wallet</Link>
          </>
        }
      />

      <div className="dash">
        <OnboardingPrompts d={d} />
        <StatsRow d={d} onAccount={() => setAcctOpen(true)} />

        <div className="grid grid-main">
          <CashFlowCard d={d} />
          <PartitionCard d={d} />
        </div>

        <div className="grid grid-main">
          <RecentActivity items={d.recentTransactions} />
          <WalletsCard wallets={d.wallets} />
        </div>
      </div>

      <AccountModal open={acctOpen} onClose={() => setAcctOpen(false)} acct={acct} kycStatus={d.onboarding.kycStatus} />
    </>
  );
}

function Hero({ name, notes = [], actions }: { name: string; notes?: any[]; actions?: React.ReactNode }) {
  const now = new Date();
  const weekday = new Intl.DateTimeFormat('en-NG', { weekday: 'long', timeZone: 'Africa/Lagos' }).format(now);
  const rest = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'Africa/Lagos' }).format(now);
  const [idx, setIdx] = useState(0);
  const note = notes[idx % Math.max(1, notes.length)];
  const g = greeting().replace(/\b\w/g, (c) => c.toUpperCase());
  return (
    <div className="hero">
      <div className="hero-inner">
        <div>
          <h1>{name ? `${g}, ${name}!` : g}</h1>
          <p><strong>{weekday},</strong> {rest}</p>
        </div>
        <div className="notif-stack">
          <div className="notif-card" aria-live="polite">
            <div className="head">
              <span className="row" style={{ gap: 6 }}><Icon name="bell" size={14} /> Notification</span>
              <Link to={note?.link ?? '/notifications'}>View <Icon name="chevron-right" size={12} /></Link>
            </div>
            <p>{note ? `${note.title}. ${note.body}` : 'You’re all caught up. Split updates and salary alerts will show here.'}</p>
            {notes.length > 1 && (
              <div className="dots" role="group" aria-label="Notifications">
                {notes.map((n, i) => <button key={n.id} type="button" onClick={() => setIdx(i)} aria-label={`Show notification ${i + 1}`} aria-pressed={i === idx} style={{ all: 'unset', cursor: 'pointer' }}><i className={i === idx ? 'on' : ''} style={{ display: 'block' }} /></button>)}
              </div>
            )}
          </div>
        </div>
        <div className="hero-actions">{actions}</div>
      </div>
    </div>
  );
}

function StatsRow({ d, onAccount }: { d: any; onAccount: () => void }) {
  const [hidden, setHidden] = useState(false);
  const acct = d.salaryAccount;
  const received = d.period.salaryReceived;
  const share = received > 0 ? Math.round((d.period.totalAllocated / received) * 100) : 0;
  const targets = d.wallets.filter((w: any) => w.targetAmount).length;
  const exp = d.expectedSalary;
  return (
    <div className="dash-stats">
      <div className="balance-block">
        <span className="lbl">Salary Account Balance</span>
        <span className="val">
          {hidden ? '₦••••••' : moneyShort(acct?.balance ?? 0)}
          <button className="eye-btn" onClick={() => setHidden((h) => !h)} aria-label={hidden ? 'Show balance' : 'Hide balance'} aria-pressed={hidden}><Icon name={hidden ? 'eye-off' : 'eye'} size={18} /></button>
        </span>
        <span className="small">
          {acct?.status === 'active' ? <><span className="muted">*****{acct.accountNumber.slice(-4)}</span> {acct.accountName}</> : <span className="muted">{acct?.status === 'pending' ? 'Account being created…' : 'No salary account yet'}</span>}{' '}
          <button className="link-btn small" onClick={onAccount}>View Account Details</button>
        </span>
      </div>
      <Link to="/splits" className="stat-card">
        <span className="lbl">Split Allocation <Icon name="chevron-right" className="chev" /></span>
        <span className="val">{moneyShort(d.period.totalAllocated)}</span>
        <span className="sub"><span>{d.activeRuleCount ?? 0} Split running</span>{received > 0 && <span className="up">↑ {share}% of Salary</span>}</span>
      </Link>
      <Link to="/wallets" className="stat-card">
        <span className="lbl">Total in Wallets <Icon name="chevron-right" className="chev" /></span>
        <span className="val">{moneyShort(d.walletTotal)}</span>
        <span className="sub"><span>{d.wallets.length} Active wallet{d.wallets.length === 1 ? '' : 's'}</span><span>{targets} Target wallet{targets === 1 ? '' : 's'}</span></span>
      </Link>
      <Link to="/rules" className="stat-card">
        <span className="lbl">Expected Next Split Run <Icon name="chevron-right" className="chev" /></span>
        <span className="val">{exp ? new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${exp.date}T00:00:00Z`)) : 'Not set'}</span>
        <span className="sub">
          <span>Fund Status:</span>
          {!exp ? <StatusBadge status="draft" label="Set payday" /> : exp.status === 'received_this_cycle' ? <StatusBadge status="success" label="Available" /> : exp.status === 'awaited' ? <StatusBadge status="pending" label="Awaited" /> : <StatusBadge status="failed" label="Unavailable" />}
        </span>
      </Link>
    </div>
  );
}

function CashFlowCard({ d }: { d: any }) {
  const trend: any[] = d.trend;
  const max = Math.max(1, ...trend.flatMap((t) => [t.toWallets ?? 0, t.toBeneficiaries ?? 0]));
  const last = trend[trend.length - 1];
  const prev = trend[trend.length - 2];
  const change = last && prev && prev.received > 0 ? Math.round(((last.received - prev.received) / prev.received) * 100) : null;
  return (
    <Card className="white">
      <div className="row-between wrap" style={{ alignItems: 'flex-start' }}>
        <div>
          <h2>Salary Allocation &amp; Split Cash Flow</h2>
          <div className="row mt-1" style={{ gap: 10 }}>
            <span style={{ fontSize: 26, fontWeight: 700 }}>{moneyShort(last?.received ?? d.period.salaryReceived)}</span>
            {change !== null && <span className={change >= 0 ? 'up small' : 'small'} style={change < 0 ? { color: 'var(--danger-text)' } : undefined}>{change >= 0 ? '+' : ''}{change}% <span className="muted">from last month</span></span>}
          </div>
        </div>
        <div className="row wrap" style={{ gap: 16 }}>
          <span className="legend"><span><i style={{ background: BLUE }} />Wallets</span><span><i style={{ background: BLACK }} />Beneficiaries</span></span>
          <span className="pill">Last {Math.max(trend.length, 1)} pay cycle{trend.length === 1 ? '' : 's'}</span>
        </div>
      </div>
      {trend.length === 0 ? (
        <p className="muted small mt-3">Your salary history will chart here after your first payday on PaySplit.</p>
      ) : (
        <figure className="mt-3" style={{ margin: '20px 0 0' }} role="img" aria-label={trend.map((t) => `${cycleLabel(t.cycle)}: wallets ${money(t.toWallets)}, beneficiaries ${money(t.toBeneficiaries)}`).join('; ')}>
          <div className="flow">
            <div className="flow-axis" aria-hidden><span>{moneyCompact(max)}</span><span>{moneyCompact(max / 2)}</span><span>₦0</span><span>-{moneyCompact(max / 2)}</span><span>-{moneyCompact(max)}</span></div>
            <div className="flow-plot">
              {trend.map((t) => (
                <div className="flow-col" key={t.cycle} title={`${cycleLabel(t.cycle)} · Wallets ${money(t.toWallets)} · Beneficiaries ${money(t.toBeneficiaries)}`}>
                  <span className="ghost" />
                  <span className="up-bar" style={{ height: `${((t.toWallets ?? 0) / max) * 100}%` }} />
                  <span className="down-bar" style={{ height: `${((t.toBeneficiaries ?? 0) / max) * 100}%` }} />
                </div>
              ))}
            </div>
          </div>
          <div className="flow-x" aria-hidden>{trend.map((t) => <span key={t.cycle}>{cycleLabel(t.cycle).split(' ')[0].slice(0, 3)}</span>)}</div>
        </figure>
      )}
    </Card>
  );
}

function PartitionCard({ d }: { d: any }) {
  const p = d.period;
  const toWallets = p.allocatedToWallets;
  const toBen = p.sentToBeneficiaries + p.pendingTransfers;
  const remaining = Math.max(0, p.salaryReceived - p.totalAllocated - p.pendingTransfers);
  const leftPct = p.salaryReceived > 0 ? Math.round((remaining / p.salaryReceived) * 100) : 0;
  return (
    <Card className="white" title="Salary Partition" action={<Link to="/rules">See rules <Icon name="chevron-right" size={12} /></Link>}>
      <div className="row" style={{ justifyContent: 'center', padding: '6px 0' }}>
        <Donut
          size={200}
          thickness={16}
          segments={[
            { label: 'Wallets', value: toWallets, color: BLUE },
            { label: 'Beneficiaries', value: toBen, color: BLACK },
            { label: 'Remaining', value: remaining, color: '#eceff3' },
          ]}
          center={
            <>
              <div className="tiny muted">Salary Remaining</div>
              <div className="strong" style={{ fontSize: 22 }}>{moneyShort(remaining)}</div>
              <div className="tiny muted">{leftPct}% Left</div>
            </>
          }
        />
      </div>
      <div className="part-bars">
        <div><div className="v">{moneyShort(toWallets)}</div><div className="tiny muted">Wallets</div><div className="bar-line" style={{ background: BLUE }} /></div>
        <div><div className="v">{moneyShort(toBen)}</div><div className="tiny muted">Beneficiaries</div><div className="bar-line" style={{ background: BLACK }} /></div>
      </div>
      <p className="tiny muted mt-2">{cycleLabel(p.label)} pay cycle</p>
    </Card>
  );
}

function RecentActivity({ items }: { items: any[] }) {
  const [filter, setFilter] = useState<'all' | 'wallet' | 'beneficiary'>('all');
  const [q, setQ] = useState('');
  const shown = useMemo(
    () =>
      items
        .filter((t) => (filter === 'all' ? true : filter === 'wallet' ? t.type === 'wallet_allocation' || t.type === 'wallet_to_salary' : t.type === 'beneficiary_transfer'))
        .filter((t) => !q || `${t.description} ${t.reference}`.toLowerCase().includes(q.toLowerCase())),
    [items, filter, q],
  );
  return (
    <Card className="white">
      <div className="toolbar">
        <h2>Recent Activity &amp; Splits</h2>
        <div className="tools">
          <SearchBox value={q} onChange={setQ} label="Search recent activity" />
          <Segmented label="Filter activity" value={filter} onChange={setFilter} options={[{ value: 'all', label: 'All Transactions' }, { value: 'wallet', label: 'Wallets' }, { value: 'beneficiary', label: 'Beneficiaries' }]} />
        </div>
      </div>
      <TxTable items={shown} showRef={false} empty={<div className="inset muted small">{items.length ? 'Nothing matches this filter.' : 'No transactions yet. When salary lands in your PaySplit account it appears here, followed by each allocation.'}</div>} />
      <div className="table-foot">
        <span>Showing {shown.length} of {items.length} activity entries</span>
        <Link to="/transactions">View Full Ledger <Icon name="chevron-right" size={12} /></Link>
      </div>
    </Card>
  );
}

function WalletsCard({ wallets }: { wallets: any[] }) {
  return (
    <Card className="white" title="Wallets" action={<Link to="/wallets">View all <Icon name="chevron-right" size={12} /></Link>}>
      {wallets.length === 0 ? (
        <div className="stack" style={{ gap: 10 }}>
          <p className="small muted">Create a wallet for savings, rent or any goal, then point a split rule at it.</p>
          <Link to="/wallets?new=1" className="btn btn-secondary btn-sm">Create a wallet</Link>
        </div>
      ) : (
        <div className="stack" style={{ gap: 10 }}>
          {wallets.slice(0, 5).map((w: any, i: number) => (
            <Link key={w.id} to={`/wallets/${w.id}`} className={`wallet-tile tone-${i % 5}`}>
              <span className="ico" aria-hidden>{WALLET_ICON[w.category] ?? '💼'}</span>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span className="strong truncate" style={{ display: 'block', fontWeight: 500 }}>{w.name}</span>
                <span className="tiny muted">{titleCase(w.category)}</span>
              </span>
              <span className="strong">{moneyShort(w.balance)}</span>
              <Icon name="chevron-right" />
            </Link>
          ))}
        </div>
      )}
    </Card>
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

function AccountModal({ open, onClose, acct, kycStatus }: { open: boolean; onClose: () => void; acct: any; kycStatus: string }) {
  const { data: meta } = useMeta();
  const qc = useQueryClient();
  const toast = useToast();
  const retry = useMutation({ mutationFn: () => post('/salary-account/retry'), onSuccess: () => { toast('Retrying account setup…'); setTimeout(() => qc.invalidateQueries(), 2500); } });
  const [amount, setAmount] = useState('600000');
  const sim = useMutation({
    mutationFn: () => post('/dev/simulate-salary', { amount: Number(amount) * 100 }),
    onSuccess: () => { toast('Salary payment sent. Watch it split in a moment.', 'success'); onClose(); [2000, 4500, 8000, 12000].forEach((ms) => setTimeout(() => qc.invalidateQueries(), ms)); },
  });

  return (
    <Modal title="Salary account details" open={open} onClose={onClose}>
      {!acct && kycStatus !== 'approved' && (
        <div className="stack">
          <p className="small muted">Your dedicated account number appears here once your identity is verified.</p>
          <Link to="/onboarding" className="btn btn-primary" onClick={onClose}>Complete KYC</Link>
        </div>
      )}
      {acct?.status === 'pending' && <p className="small muted" role="status">We’re creating your account with our banking partner. This usually takes a few seconds.</p>}
      {acct?.status === 'failed' && (
        <div className="stack" style={{ gap: 10 }}>
          <p className="small">{acct.failureReason}</p>
          <Button variant="secondary" size="sm" onClick={() => retry.mutate()} loading={retry.isPending}>Retry setup</Button>
        </div>
      )}
      {acct?.status === 'active' && (
        <div className="stack">
          <div className="inset stack" style={{ gap: 12 }}>
            <div className="row-between">
              <div className="kv"><span className="k">Account Number:</span><span className="big-number">{acct.accountNumber}</span></div>
              <CopyButton text={`${acct.accountName}\n${acct.accountNumber}\n${acct.bankName}`} label="Copy" />
            </div>
            <div className="kv"><span className="k">Account Name:</span><span className="v">{acct.accountName}</span></div>
            <div className="kv"><span className="k">Bank Name:</span><span className="v">{acct.bankName}</span></div>
            <div className="kv"><span className="k">Available balance:</span><span className="v">{money(acct.balance)}</span></div>
            {acct.pendingOutgoing > 0 && <span className="tiny muted">{money(acct.pendingOutgoing)} held for transfers awaiting bank confirmation</span>}
          </div>
          <p className="tiny muted">Give these details to your employer. Salary paid here is split automatically by your active rules.</p>
          {meta?.providers.paymentsSimulated && (
            <form className="stack" style={{ gap: 8 }} onSubmit={(e) => { e.preventDefault(); sim.mutate(); }}>
              <span className="small strong">Sandbox: simulate a salary payment</span>
              <div className="row">
                <label className="sr-only" htmlFor="sim-amt">Simulated salary amount in naira</label>
                <div className="input-group" style={{ flex: 1 }}><span className="prefix" aria-hidden>₦</span><input id="sim-amt" className="input has-prefix" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} /></div>
                <Button type="submit" loading={sim.isPending}>Simulate salary</Button>
              </div>
            </form>
          )}
          {sim.error && <Alert tone="danger">{(sim.error as Error).message}</Alert>}
        </div>
      )}
    </Modal>
  );
}
