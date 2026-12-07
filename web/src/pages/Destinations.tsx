import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, del, get, newIdempotencyKey, patch, post } from '../api/client';
import { useMe, useMeta } from '../api/session';
import { Alert, Button, Card, Empty, ErrorState, Icon, Loading, Modal, PageHeader, Progress, SearchBox, Segmented, SelectField, StatusBadge, TextField, fieldErrors, useToast } from '../components/ui';
import { TxTable } from '../components/shared';
import { allocationLabel, date, fromKobo, money, titleCase, toKobo } from '../lib/format';

const WALLET_ICON: Record<string, string> = { savings: '🏦', emergency: '🛟', rent: '🏠', bills: '🧾', education: '🎓', travel: '✈️', investment: '📈', other: '💼' };

// ------------------------------------------------------------------ wallets

export function DestTabs({ active }: { active: 'wallet' | 'beneficiary' }) {
  return (
    <nav className="segmented" aria-label="Destination type">
      <Link to="/wallets" className={active === 'wallet' ? 'active' : ''} aria-current={active === 'wallet' ? 'page' : undefined}>Wallet</Link>
      <Link to="/beneficiaries" className={active === 'beneficiary' ? 'active' : ''} aria-current={active === 'beneficiary' ? 'page' : undefined}>Beneficiary</Link>
    </nav>
  );
}

export function WalletsPage() {
  const [params, setParams] = useSearchParams();
  const { data: me } = useMe();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['wallets'], queryFn: () => get('/wallets') });
  const open = params.get('new') === '1';
  return (
    <div className="page">
      <PageHeader title="Destinations" />
      <div className="row-between wrap">
        <DestTabs active="wallet" />
        <Button onClick={() => setParams({ new: '1' })}><Icon name="plus" size={15} /> Create Wallet</Button>
      </div>
      {isLoading && <Card><Loading /></Card>}
      {error && <ErrorState error={error} onRetry={refetch} />}
      {data && data.length === 0 && (
        <Card><Empty icon="🏦" title="No wallets yet" action={<Button onClick={() => setParams({ new: '1' })}>Create your first wallet</Button>}>Wallets hold money for a purpose, like savings, rent or school fees. Point a split rule at one and it fills itself every payday.</Empty></Card>
      )}
      {data && data.length > 0 && (
        <div className="grid grid-3">
          {data.map((w: any, i: number) => (
            <article key={w.id} className={`wallet-card tone-${i % 5}`}>
              <div className="row-between">
                <div className="row" style={{ gap: 10 }}>
                  <span className={`w-ico ico-${i % 5}`} aria-hidden>{WALLET_ICON[w.category]}</span>
                  <div>
                    <div style={{ fontWeight: 500 }}>{w.name}</div>
                    <div className="tiny muted">{titleCase(w.category)}</div>
                  </div>
                </div>
                {w.rule ? <StatusBadge status={w.rule.status} label={`Rule ${w.rule.status}`} /> : <span className="badge badge-neutral">No rule</span>}
              </div>
              <div className="amount">{money(w.balance).replace(/\.00$/, '')}</div>
              {w.targetAmount ? (
                <div className="stack" style={{ gap: 8 }}>
                  <div className="row-between small"><span className="muted">Target: <strong style={{ color: 'var(--text)', fontWeight: 600 }}>{money(w.targetAmount).replace(/\.00$/, '')}</strong></span><span className="strong">{Math.round(w.targetProgress * 100)}%</span></div>
                  <Progress value={w.targetProgress} label={`${w.name} progress to target`} />
                </div>
              ) : (
                <span className="tiny muted">No target set</span>
              )}
              <div className="foot"><span>Created: {date(w.createdAt)}</span><Link to={`/wallets/${w.id}`}>View wallet <Icon name="arrow-right" size={13} /></Link></div>
            </article>
          ))}
        </div>
      )}
      {data && data.length > 0 && me?.kycStatus === 'approved' && <WalletActivity />}
      <WalletForm open={open} onClose={() => setParams({})} />
    </div>
  );
}

function WalletActivity() {
  const [filter, setFilter] = useState<'all' | 'in' | 'out'>('all');
  const type = filter === 'in' ? 'wallet_allocation' : filter === 'out' ? 'wallet_to_salary' : '';
  const { data } = useQuery({ queryKey: ['transactions', 'wallet-activity', type], queryFn: () => get(`/transactions?pageSize=${type ? 10 : 30}${type ? `&type=${type}` : ''}`) });
  const items = (data?.items ?? []).filter((t: any) => t.type === 'wallet_allocation' || t.type === 'wallet_to_salary').slice(0, 10);
  return (
    <Card>
      <div className="toolbar">
        <h2>All Wallet Activity</h2>
        <Segmented label="Filter wallet activity" value={filter} onChange={setFilter} options={[{ value: 'all', label: 'All' }, { value: 'in', label: 'Money in' }, { value: 'out', label: 'Money out' }]} />
      </div>
      <TxTable items={items} empty={<div className="inset small muted">No wallet activity yet. Allocations from your split rules will appear here.</div>} />
      <div className="table-foot"><span>Showing {items.length} activity entries</span><Link to="/transactions?type=wallet_allocation">View all <Icon name="chevron-right" size={12} /></Link></div>
    </Card>
  );
}

export function WalletForm({ open, onClose, wallet }: { open: boolean; onClose: () => void; wallet?: any }) {
  const { data: meta } = useMeta();
  const qc = useQueryClient();
  const nav = useNavigate();
  const toast = useToast();
  const [form, setForm] = useState({ name: '', category: 'savings', target: '', description: '' });
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState<'save' | 'rule' | null>(null);
  useEffect(() => {
    if (open) setForm({ name: wallet?.name ?? '', category: wallet?.category ?? 'savings', target: fromKobo(wallet?.targetAmount), description: wallet?.description ?? '' });
  }, [open, wallet]);
  const targetKobo = form.target ? toKobo(form.target) : null;
  const targetError = form.target && (targetKobo === null || targetKobo <= 0) ? 'Enter a valid positive amount' : undefined;

  const save = async (andRule: boolean) => {
    if (targetError) return;
    setBusy(andRule ? 'rule' : 'save');
    setError(null);
    try {
      const body = { name: form.name, category: form.category, targetAmount: targetKobo, description: form.description || null };
      let id = wallet?.id;
      if (wallet) await patch(`/wallets/${wallet.id}`, body);
      else id = (await post('/wallets', body)).id;
      await qc.invalidateQueries();
      toast(wallet ? 'Wallet updated' : 'Wallet created', 'success');
      onClose();
      if (andRule) nav(`/rules/new?destinationType=wallet&destinationId=${id}`);
      else if (!wallet) nav(`/wallets/${id}`);
    } catch (err) {
      setError(err as ApiError);
    } finally {
      setBusy(null);
    }
  };
  const fe = fieldErrors(error);
  return (
    <Modal
      title={wallet ? 'Edit wallet' : 'Create a wallet'}
      open={open}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={() => save(false)} loading={busy === 'save'} disabled={!form.name || Boolean(busy)}>{wallet ? 'Save changes' : 'Save wallet'}</Button>
          {!wallet && <Button onClick={() => save(true)} loading={busy === 'rule'} disabled={!form.name || Boolean(busy)}>Save and create split rule</Button>}
        </>
      }
    >
      <form className="form" onSubmit={(e: FormEvent) => { e.preventDefault(); save(false); }}>
        {error && !error.fields && <Alert tone="danger">{error.message}</Alert>}
        <TextField label="Wallet name" required maxLength={40} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} error={fe.name} placeholder="e.g. Emergency fund" />
        <SelectField label="Category" required value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} options={(meta?.walletCategories ?? []).map((c) => ({ value: c, label: titleCase(c) }))} />
        <TextField label="Target amount (optional)" prefix="₦" inputMode="decimal" value={form.target} onChange={(e) => setForm({ ...form, target: e.target.value })} error={targetError ?? fe.targetAmount} hint="A goal to track progress. It doesn’t lock the money." />
        <TextField label="Description (optional)" maxLength={200} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
      </form>
    </Modal>
  );
}

export function WalletDetailPage() {
  const { id } = useParams();
  const { data: me } = useMe();
  const qc = useQueryClient();
  const nav = useNavigate();
  const toast = useToast();
  const { data: w, isLoading, error, refetch } = useQuery({ queryKey: ['wallet', id], queryFn: () => get(`/wallets/${id}`) });
  const [edit, setEdit] = useState(false);
  const [move, setMove] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [filter, setFilter] = useState<'all' | 'in' | 'out'>('all');
  const remove = useMutation({
    mutationFn: () => del(`/wallets/${id}`),
    onSuccess: () => { qc.invalidateQueries(); toast('Wallet removed', 'success'); nav('/wallets'); },
  });
  if (isLoading) return <div className="page"><Card><Loading /></Card></div>;
  if (error || !w) return <div className="page"><ErrorState error={error} onRetry={refetch} /></div>;
  const verified = me?.kycStatus === 'approved';
  const activity = (w.recentActivity as any[]).filter((t) => (filter === 'all' ? true : filter === 'in' ? t.type === 'wallet_allocation' : t.type === 'wallet_to_salary'));
  return (
    <div className="page">
      <PageHeader
        back={{ to: '/wallets', label: 'Destinations' }}
        title={w.name}
        subtitle={`${titleCase(w.category)}${w.description ? ` · ${w.description}` : ''}`}
        actions={
          <>
            <Button variant="ghost" onClick={() => setConfirmDelete(true)}>Remove</Button>
            <Button variant="secondary" onClick={() => setEdit(true)}><Icon name="edit" size={15} /> Edit Wallet</Button>
            <Button onClick={() => setMove(true)} disabled={!verified || w.balance === 0} title={!verified ? 'Verify your identity first' : 'Move money back to your salary account'}>Move</Button>
          </>
        }
      />
      <div className="grid grid-4">
        <div className="stat-card"><span className="lbl">Available Balance</span><span className="val">{money(w.balance)}</span></div>
        <div className="stat-card"><span className="lbl">Total Allocated</span><span className="val">{money(w.totalAllocated)}</span><span className="sub">Cumulative salary split</span></div>
        <div className="stat-card"><span className="lbl">Total Moved back</span><span className="val">{money(w.totalMovedToSalary)}</span><span className="sub">To your salary account</span></div>
        <div className="stat-card">
          <span className="lbl">Goal Progress {w.targetAmount ? <span className="strong">{Math.round(w.targetProgress * 100)}%</span> : null}</span>
          {w.targetAmount ? (
            <>
              <span className="val">{money(w.targetAmount).replace(/\.00$/, '')}</span>
              <div className="mt-1"><Progress value={w.targetProgress} label="Progress to target" /></div>
            </>
          ) : (
            <span className="sub mt-2">No target set. <button className="link-btn small" onClick={() => setEdit(true)}>Add a target</button></span>
          )}
        </div>
      </div>
      <div className="grid grid-side">
        <LinkedRuleCard rule={w.rule} destinationType="wallet" destinationId={w.id} />
        <Card>
          <div className="toolbar">
            <h2>Wallet Transaction History</h2>
            <Segmented label="Filter wallet history" value={filter} onChange={setFilter} options={[{ value: 'all', label: 'All' }, { value: 'in', label: 'Allocated' }, { value: 'out', label: 'Moved' }]} />
          </div>
          <TxTable items={activity} showRef={false} empty={<div className="inset small muted">No activity yet. Allocations from your split rule will appear here.</div>} />
          <div className="table-foot"><span>Showing {activity.length} entries</span><Link to={`/transactions?walletId=${w.id}`}>Full history <Icon name="chevron-right" size={12} /></Link></div>
        </Card>
      </div>
      <WalletForm open={edit} onClose={() => setEdit(false)} wallet={w} />
      <MoveToSalary open={move} onClose={() => setMove(false)} wallet={w} />
      <Modal title="Remove this wallet?" open={confirmDelete} onClose={() => setConfirmDelete(false)} footer={<><Button variant="secondary" onClick={() => setConfirmDelete(false)}>Cancel</Button><Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>Remove wallet</Button></>}>
        <p>The wallet will be hidden but its history is kept. A wallet with money in it, or with a linked split rule, can’t be removed.</p>
        {remove.error && <div className="mt-2"><Alert tone="danger">{(remove.error as Error).message}</Alert></div>}
      </Modal>
    </div>
  );
}

function MoveToSalary({ open, onClose, wallet }: { open: boolean; onClose: () => void; wallet: any }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [amount, setAmount] = useState('');
  const [step, setStep] = useState<'enter' | 'confirm'>('enter');
  const [key, setKey] = useState(newIdempotencyKey);
  useEffect(() => {
    if (open) { setAmount(''); setStep('enter'); setKey(newIdempotencyKey()); }
  }, [open]);
  const kobo = toKobo(amount);
  const invalid = amount && (kobo === null || kobo <= 0) ? 'Enter a valid amount' : kobo && kobo > wallet.balance ? `You can move up to ${money(wallet.balance)}` : undefined;
  const run = useMutation({
    mutationFn: () => post(`/wallets/${wallet.id}/move-to-salary`, { amount: kobo }, { idempotencyKey: key }),
    onSuccess: () => { qc.invalidateQueries(); toast(`${money(kobo)} moved to your salary account`, 'success'); onClose(); },
  });
  return (
    <Modal
      title="Move to salary account"
      open={open}
      onClose={onClose}
      footer={
        step === 'enter' ? (
          <><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!kobo || Boolean(invalid)} onClick={() => setStep('confirm')}>Review</Button></>
        ) : (
          <><Button variant="secondary" onClick={() => setStep('enter')}>Back</Button><Button loading={run.isPending} onClick={() => run.mutate()}>Confirm move</Button></>
        )
      }
    >
      {step === 'enter' ? (
        <div className="form">
          <TextField label="Amount" prefix="₦" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} error={invalid} hint={`Available: ${money(wallet.balance)}`} autoFocus />
          <button className="link-btn small" style={{ alignSelf: 'flex-start' }} onClick={() => setAmount(fromKobo(wallet.balance))}>Move everything</button>
        </div>
      ) : (
        <dl className="dl">
          <dt>From</dt><dd>{wallet.name} wallet</dd>
          <dt>To</dt><dd>Your PaySplit salary account</dd>
          <dt>Amount</dt><dd>{money(kobo)}</dd>
          <dt>Fee</dt><dd>{money(0)}</dd>
        </dl>
      )}
      {run.error && <div className="mt-2"><Alert tone="danger">{(run.error as Error).message}</Alert></div>}
    </Modal>
  );
}

export function LinkedRuleCard({ rule, destinationType, destinationId }: { rule: any; destinationType: 'wallet' | 'beneficiary'; destinationId: string }) {
  return (
    <Card title="Linked Rule" action={rule ? <Link to={`/rules/${rule.id}`}>Open <Icon name="chevron-right" size={12} /></Link> : undefined}>
      {rule ? (
        <div className="inset stack" style={{ gap: 10 }}>
          <div className="row-between"><span className="small muted">Allocation Method &amp; Value</span><StatusBadge status={rule.status} /></div>
          <div className="strong" style={{ fontSize: 16 }}>{allocationLabel(rule)}</div>
          <div className="tiny muted">{rule.name} · Priority {rule.priority}</div>
          <Link className="btn btn-outline btn-sm btn-block" to={`/rules/${rule.id}/edit`}><Icon name="refresh" size={14} /> Reconfigure Rule</Link>
          {rule.updatedAt && <span className="tiny muted">Last Modified: {date(rule.updatedAt)}</span>}
        </div>
      ) : (
        <div className="inset stack" style={{ gap: 10 }}>
          <p className="small muted">No rule yet. Add one to send part of each salary here automatically.</p>
          <Link className="btn btn-primary btn-sm" to={`/rules/new?destinationType=${destinationType}&destinationId=${destinationId}`}>Create split rule</Link>
        </div>
      )}
    </Card>
  );
}

// ------------------------------------------------------------ beneficiaries

export function BeneficiariesPage() {
  const [params, setParams] = useSearchParams();
  const nav = useNavigate();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['beneficiaries'], queryFn: () => get('/beneficiaries') });
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<'all' | 'active' | 'paused'>('all');
  const rows = (data ?? []).filter((b: any) => (filter === 'all' ? true : b.rule?.status === filter)).filter((b: any) => !q || `${b.name} ${b.accountName} ${b.bankName}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="page">
      <PageHeader title="Destinations" />
      <div className="row-between wrap">
        <DestTabs active="beneficiary" />
        <Button onClick={() => setParams({ new: '1' })}><Icon name="plus" size={15} /> Add beneficiary</Button>
      </div>
      {isLoading && <Card><Loading /></Card>}
      {error && <ErrorState error={error} onRetry={refetch} />}
      {data && data.length === 0 && (
        <Card><Empty icon="👥" title="No beneficiaries saved" action={<Button onClick={() => setParams({ new: '1' })}>Add a beneficiary</Button>}>Save the bank details of family, your landlord or anyone you pay regularly. Adding someone never sends money by itself.</Empty></Card>
      )}
      {data && data.length > 0 && (
        <Card>
          <div className="toolbar">
            <h2>All Beneficiary</h2>
            <div className="tools">
              <SearchBox value={q} onChange={setQ} label="Search beneficiaries" />
              <Segmented label="Filter by rule status" value={filter} onChange={setFilter} options={[{ value: 'all', label: 'All' }, { value: 'active', label: 'Active' }, { value: 'paused', label: 'Paused' }]} />
            </div>
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th className="chk"><input type="checkbox" aria-label="Select all" /></th><th>Recipient / Entity</th><th>Bank Name</th><th>Account Number</th><th>Category</th><th>Split rule</th><th className="right">Action</th></tr></thead>
              <tbody>
                {rows.map((b: any) => (
                  <tr key={b.id} className="clickable" onClick={() => nav(`/beneficiaries/${b.id}`)}>
                    <td className="chk" onClick={(e) => e.stopPropagation()}><input type="checkbox" aria-label={`Select ${b.name}`} /></td>
                    <td><Link to={`/beneficiaries/${b.id}`} style={{ color: 'var(--text)' }} onClick={(e) => e.stopPropagation()}>{b.name}</Link><div className="tiny muted">{b.accountName}</div></td>
                    <td>{b.bankName}</td>
                    <td>{b.accountNumberMasked.replace(/^\*+/, '*****')}</td>
                    <td><span className="pill">{titleCase(b.category)}</span></td>
                    <td>{b.rule ? <span className="row" style={{ gap: 6 }}><span className="strong">{allocationLabel(b.rule)}</span><StatusBadge status={b.rule.status} /></span> : <span className="muted">None</span>}</td>
                    <td className="right nowrap" onClick={(e) => e.stopPropagation()}>
                      <Link className="act-btn" to={`/beneficiaries/${b.id}`} aria-label={`View ${b.name}`}><Icon name="eye" /></Link>
                      <Link className="act-btn" to={`/beneficiaries/${b.id}?edit=1`} aria-label={`Edit ${b.name}`}><Icon name="edit" /></Link>
                      <Link className="act-btn del" to={`/beneficiaries/${b.id}?remove=1`} aria-label={`Remove ${b.name}`}><Icon name="trash" /></Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="table-foot"><span>Showing {rows.length} of {data.length} beneficiaries</span></div>
        </Card>
      )}
      <BeneficiaryForm open={params.get('new') === '1'} onClose={() => setParams({})} />
    </div>
  );
}

export function BeneficiaryForm({ open, onClose, beneficiary }: { open: boolean; onClose: () => void; beneficiary?: any }) {
  const { data: meta } = useMeta();
  const qc = useQueryClient();
  const nav = useNavigate();
  const toast = useToast();
  const banks = useQuery({ queryKey: ['banks'], queryFn: () => get('/banks'), enabled: open, staleTime: 3600_000 });
  const [form, setForm] = useState({ name: '', category: 'family', bankCode: '', accountNumber: '', narration: '' });
  const [resolved, setResolved] = useState<{ name?: string; error?: string; loading?: boolean }>({});
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState<'save' | 'rule' | null>(null);
  useEffect(() => {
    if (open) {
      setForm({ name: beneficiary?.name ?? '', category: beneficiary?.category ?? 'family', bankCode: beneficiary?.bankCode ?? '', accountNumber: '', narration: beneficiary?.narration ?? '' });
      setResolved({});
      setError(null);
    }
  }, [open, beneficiary]);

  const bankChanging = !beneficiary || form.accountNumber.length > 0 || form.bankCode !== beneficiary.bankCode;
  useEffect(() => {
    if (!open || form.accountNumber.length !== 10 || !form.bankCode) {
      setResolved({});
      return;
    }
    let cancelled = false;
    setResolved({ loading: true });
    const t = setTimeout(() => {
      get(`/banks/resolve?accountNumber=${form.accountNumber}&bankCode=${form.bankCode}`)
        .then((r) => !cancelled && setResolved({ name: r.accountName }))
        .catch((e) => !cancelled && setResolved({ error: e.message }));
    }, 350);
    return () => { cancelled = true; clearTimeout(t); };
  }, [form.accountNumber, form.bankCode, open]);

  const canSave = form.name && (beneficiary ? !bankChanging || resolved.name : resolved.name);
  const save = async (andRule: boolean) => {
    setBusy(andRule ? 'rule' : 'save');
    setError(null);
    try {
      let id = beneficiary?.id;
      const body: any = { name: form.name, category: form.category, narration: form.narration || null };
      if (bankChanging) Object.assign(body, { bankCode: form.bankCode, accountNumber: form.accountNumber });
      if (beneficiary) await patch(`/beneficiaries/${id}`, body);
      else id = (await post('/beneficiaries', body)).id;
      await qc.invalidateQueries();
      toast(beneficiary ? 'Beneficiary updated' : 'Beneficiary saved', 'success');
      onClose();
      if (andRule) nav(`/rules/new?destinationType=beneficiary&destinationId=${id}`);
      else if (!beneficiary) nav(`/beneficiaries/${id}`);
    } catch (err) {
      setError(err as ApiError);
    } finally {
      setBusy(null);
    }
  };
  const fe = fieldErrors(error);
  return (
    <Modal
      title={beneficiary ? 'Edit beneficiary' : 'Add a beneficiary'}
      open={open}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={() => save(false)} loading={busy === 'save'} disabled={!canSave || Boolean(busy)}>{beneficiary ? 'Save changes' : 'Save beneficiary'}</Button>
          {!beneficiary && <Button onClick={() => save(true)} loading={busy === 'rule'} disabled={!canSave || Boolean(busy)}>Save and create split rule</Button>}
        </>
      }
    >
      <form className="form" onSubmit={(e) => { e.preventDefault(); if (canSave) save(false); }}>
        {error && !error.fields && <Alert tone="danger">{error.message}</Alert>}
        {banks.error && <Alert tone="warning">{(banks.error as Error).message}</Alert>}
        <TextField label="Beneficiary name" required maxLength={60} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} error={fe.name} placeholder="e.g. Mum" hint="A name you’ll recognise." />
        <SelectField label="Category" required value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} options={(meta?.beneficiaryCategories ?? []).map((c) => ({ value: c, label: titleCase(c) }))} />
        {beneficiary && !bankChanging && <p className="small muted">Current account: {beneficiary.bankName} {beneficiary.accountNumberMasked} ({beneficiary.accountName}). Enter new details below only if they changed; we’ll re-verify them.</p>}
        <SelectField label="Bank" required={!beneficiary} value={form.bankCode} onChange={(e) => setForm({ ...form, bankCode: e.target.value })} placeholder={banks.isLoading ? 'Loading banks…' : 'Select a bank'} options={(banks.data ?? []).map((b: any) => ({ value: b.code, label: b.name }))} />
        <TextField label="Account number" required={!beneficiary} inputMode="numeric" maxLength={10} autoComplete="off" value={form.accountNumber} onChange={(e) => setForm({ ...form, accountNumber: e.target.value.replace(/\D/g, '') })} error={resolved.error ?? fe.accountNumber} hint="10-digit NUBAN" />
        <div aria-live="polite">
          {resolved.loading && <p className="small muted"><span className="spinner" aria-hidden /> Checking account…</p>}
          {resolved.name && <Alert tone="success" title="Account verified">{resolved.name}. Confirm this is the right person before saving.</Alert>}
        </div>
        <TextField label="Payment narration (optional)" maxLength={60} value={form.narration} onChange={(e) => setForm({ ...form, narration: e.target.value })} hint="Shown on their bank statement." />
      </form>
    </Modal>
  );
}

export function BeneficiaryDetailPage() {
  const { id } = useParams();
  const qc = useQueryClient();
  const nav = useNavigate();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const { data: b, isLoading, error, refetch } = useQuery({ queryKey: ['beneficiary', id], queryFn: () => get(`/beneficiaries/${id}`) });
  const edit = params.get('edit') === '1';
  const confirmDelete = params.get('remove') === '1';
  const setEdit = (v: boolean) => setParams(v ? { edit: '1' } : {});
  const setConfirmDelete = (v: boolean) => setParams(v ? { remove: '1' } : {});
  const remove = useMutation({ mutationFn: () => del(`/beneficiaries/${id}`), onSuccess: () => { qc.invalidateQueries(); toast('Beneficiary removed', 'success'); nav('/beneficiaries'); } });
  if (isLoading) return <div className="page"><Card><Loading /></Card></div>;
  if (error || !b) return <div className="page"><ErrorState error={error} onRetry={refetch} /></div>;
  return (
    <div className="page">
      <PageHeader back={{ to: '/beneficiaries', label: 'Destinations' }} title={b.name} actions={<><Button variant="ghost" onClick={() => setConfirmDelete(true)}>Remove</Button><Button variant="secondary" onClick={() => setEdit(true)}><Icon name="edit" size={15} /> Edit</Button></>} />
      <div className="grid grid-side">
        <div className="stack">
          <Card className="card-blue">
            <div className="row-between"><span>Total Allocated</span><Icon name="chevron-right" className="chev" /></div>
            <div className="stat-value mt-3" style={{ fontSize: 30 }}>{money(b.totalSent).replace(/\.00$/, '')}</div>
            <div className="small muted">Cumulative salary split</div>
          </Card>
          <LinkedRuleCard rule={b.rule} destinationType="beneficiary" destinationId={b.id} />
          <div className="inset stack" style={{ gap: 12 }}>
            <div className="row-between" style={{ alignItems: 'flex-start' }}>
              <div className="kv"><span className="k">Account Number:</span><span className="big-number">{b.accountNumberMasked}</span></div>
              {b.accountNameVerified && <StatusBadge status="success" label="Verified" />}
            </div>
            <div className="kv"><span className="k">Account Name:</span><span className="v">{b.accountName}</span></div>
            <div className="kv"><span className="k">Bank Name:</span><span className="v">{b.bankName}</span></div>
            <div className="kv"><span className="k">Category:</span><span className="v">{titleCase(b.category)}</span></div>
            <div className="kv"><span className="k">Narration:</span><span className="v">{b.narration ?? '—'}</span></div>
            <div className="kv"><span className="k">Added:</span><span className="v">{date(b.createdAt)}</span></div>
          </div>
        </div>
        <Card>
          <div className="toolbar"><h2>Transfer History</h2></div>
          <TxTable items={b.recentTransfers} showRef={false} empty={<div className="inset small muted">No transfers yet.</div>} />
          <div className="table-foot"><span>Showing {b.recentTransfers.length} transfers</span><Link to={`/transactions?beneficiaryId=${b.id}`}>Full history <Icon name="chevron-right" size={12} /></Link></div>
        </Card>
      </div>
      <BeneficiaryForm open={edit} onClose={() => setEdit(false)} beneficiary={b} />
      <Modal title="Remove this beneficiary?" open={confirmDelete} onClose={() => setConfirmDelete(false)} footer={<><Button variant="secondary" onClick={() => setConfirmDelete(false)}>Cancel</Button><Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>Remove</Button></>}>
        <p>Past transfers stay in your history. If a split rule points here, delete it first so no salary is redirected silently.</p>
        {remove.error && <div className="mt-2"><Alert tone="danger">{(remove.error as Error).message}</Alert></div>}
      </Modal>
    </div>
  );
}
