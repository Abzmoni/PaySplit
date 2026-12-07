import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, del, get, newIdempotencyKey, patch, post } from '../api/client';
import { useMe, useMeta } from '../api/session';
import { Alert, Button, Card, Empty, ErrorState, Loading, Modal, PageHeader, Progress, SelectField, StatusBadge, TextField, fieldErrors, useToast } from '../components/ui';
import { TxList } from '../components/shared';
import { allocationLabel, date, fromKobo, money, titleCase, toKobo } from '../lib/format';

const WALLET_ICON: Record<string, string> = { savings: '🏦', emergency: '🛟', rent: '🏠', bills: '🧾', education: '🎓', travel: '✈️', investment: '📈', other: '💼' };

// ------------------------------------------------------------------ wallets

export function WalletsPage() {
  const [params, setParams] = useSearchParams();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['wallets'], queryFn: () => get('/wallets') });
  const open = params.get('new') === '1';
  const total = (data ?? []).reduce((s: number, w: any) => s + w.balance, 0);
  return (
    <div className="page">
      <PageHeader title="Wallets" subtitle={`Purpose-based pots inside PaySplit. ${data ? `Total ${money(total)}.` : ''}`} actions={<Button onClick={() => setParams({ new: '1' })}>+ New wallet</Button>} />
      {isLoading && <Card><Loading /></Card>}
      {error && <ErrorState error={error} onRetry={refetch} />}
      {data && data.length === 0 && (
        <Card><Empty icon="🏦" title="No wallets yet" action={<Button onClick={() => setParams({ new: '1' })}>Create your first wallet</Button>}>Wallets hold money for a purpose, like savings, rent or school fees. Point a split rule at one and it fills itself every payday.</Empty></Card>
      )}
      {data && data.length > 0 && (
        <div className="grid grid-3">
          {data.map((w: any, i: number) => (
            <Link key={w.id} to={`/wallets/${w.id}`} className="card dest-card">
              <div className="row-between">
                <span className={`tx-icon tone-${i % 5}`} aria-hidden>{WALLET_ICON[w.category]}</span>
                {w.rule ? <StatusBadge status={w.rule.status} label={`Rule ${w.rule.status}`} /> : <span className="badge badge-neutral plain">No rule</span>}
              </div>
              <div>
                <h3>{w.name}</h3>
                <span className="small muted">{titleCase(w.category)}</span>
              </div>
              <div className="stat-value" style={{ fontSize: 22 }}>{money(w.balance)}</div>
              {w.targetAmount ? (
                <div className="stack" style={{ gap: 6 }}>
                  <Progress value={w.targetProgress} label={`${w.name} progress to target`} />
                  <span className="tiny muted">{Math.round(w.targetProgress * 100)}% of {money(w.targetAmount)} target</span>
                </div>
              ) : (
                <span className="tiny muted">No target set</span>
              )}
            </Link>
          ))}
        </div>
      )}
      <WalletForm open={open} onClose={() => setParams({})} />
    </div>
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
  const remove = useMutation({
    mutationFn: () => del(`/wallets/${id}`),
    onSuccess: () => { qc.invalidateQueries(); toast('Wallet removed', 'success'); nav('/wallets'); },
  });
  if (isLoading) return <div className="page"><Card><Loading /></Card></div>;
  if (error || !w) return <div className="page"><ErrorState error={error} onRetry={refetch} /></div>;
  const verified = me?.kycStatus === 'approved';
  return (
    <div className="page">
      <PageHeader
        back={{ to: '/wallets', label: 'Wallets' }}
        title={`${WALLET_ICON[w.category]} ${w.name}`}
        subtitle={`${titleCase(w.category)}${w.description ? ` · ${w.description}` : ''}`}
        actions={
          <>
            <Button variant="secondary" onClick={() => setEdit(true)}>Edit</Button>
            <Button variant="secondary" onClick={() => setMove(true)} disabled={!verified || w.balance === 0} title={!verified ? 'Verify your identity first' : undefined}>Move to salary account</Button>
            <Button variant="ghost" onClick={() => setConfirmDelete(true)}>Remove</Button>
          </>
        }
      />
      <div className="grid grid-main">
        <div className="stack">
          <div className="grid grid-3">
            <Card><div className="stat"><span className="stat-label">Available balance</span><span className="stat-value">{money(w.balance)}</span></div></Card>
            <Card><div className="stat"><span className="stat-label">Total allocated in</span><span className="stat-value" style={{ fontSize: 20 }}>{money(w.totalAllocated)}</span></div></Card>
            <Card><div className="stat"><span className="stat-label">Moved to salary account</span><span className="stat-value" style={{ fontSize: 20 }}>{money(w.totalMovedToSalary)}</span></div></Card>
          </div>
          <Card title="Recent activity" action={<Link to={`/transactions?walletId=${w.id}`}>Full history</Link>}>
            <TxList items={w.recentActivity} empty={<p className="muted small">No activity yet. Allocations from your split rule will appear here.</p>} />
          </Card>
        </div>
        <div className="stack">
          <Card title="Target">
            {w.targetAmount ? (
              <div className="stack" style={{ gap: 8 }}>
                <div className="row-between"><span className="strong">{Math.round(w.targetProgress * 100)}%</span><span className="small muted">{money(w.balance)} of {money(w.targetAmount)}</span></div>
                <Progress value={w.targetProgress} label="Progress to target" />
                <p className="tiny muted">Targets are informational. They don’t lock funds or change how splits run.</p>
              </div>
            ) : (
              <div className="stack" style={{ gap: 8 }}>
                <p className="small muted">No target set.</p>
                <Button variant="secondary" size="sm" onClick={() => setEdit(true)}>Add a target</Button>
              </div>
            )}
          </Card>
          <LinkedRuleCard rule={w.rule} destinationType="wallet" destinationId={w.id} />
        </div>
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
    <Card title="Split rule" action={rule ? <Link to={`/rules/${rule.id}`}>Open</Link> : undefined}>
      {rule ? (
        <div className="stack" style={{ gap: 8 }}>
          <div className="row-between"><span className="strong">{rule.name}</span><StatusBadge status={rule.status} /></div>
          <div className="small muted">{allocationLabel(rule)} · Priority {rule.priority}</div>
          <Link className="btn btn-secondary btn-sm" to={`/rules/${rule.id}/edit`}>Reconfigure rule</Link>
        </div>
      ) : (
        <div className="stack" style={{ gap: 8 }}>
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
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['beneficiaries'], queryFn: () => get('/beneficiaries') });
  return (
    <div className="page">
      <PageHeader title="Beneficiaries" subtitle="People and businesses you pay from your salary." actions={<Button onClick={() => setParams({ new: '1' })}>+ Add beneficiary</Button>} />
      {isLoading && <Card><Loading /></Card>}
      {error && <ErrorState error={error} onRetry={refetch} />}
      {data && data.length === 0 && (
        <Card><Empty icon="👥" title="No beneficiaries saved" action={<Button onClick={() => setParams({ new: '1' })}>Add a beneficiary</Button>}>Save the bank details of family, your landlord or anyone you pay regularly. Adding someone never sends money by itself.</Empty></Card>
      )}
      {data && data.length > 0 && (
        <Card flush>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Name</th><th>Category</th><th>Bank</th><th>Account</th><th>Split rule</th></tr></thead>
              <tbody>
                {data.map((b: any) => (
                  <tr key={b.id}>
                    <td><Link to={`/beneficiaries/${b.id}`} className="strong">{b.name}</Link><div className="tiny muted">{b.accountName}</div></td>
                    <td>{titleCase(b.category)}</td>
                    <td>{b.bankName}</td>
                    <td className="mono">{b.accountNumberMasked}</td>
                    <td>{b.rule ? <span className="small">{allocationLabel(b.rule)} <StatusBadge status={b.rule.status} /></span> : <span className="muted small">None</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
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
  const { data: b, isLoading, error, refetch } = useQuery({ queryKey: ['beneficiary', id], queryFn: () => get(`/beneficiaries/${id}`) });
  const [edit, setEdit] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const remove = useMutation({ mutationFn: () => del(`/beneficiaries/${id}`), onSuccess: () => { qc.invalidateQueries(); toast('Beneficiary removed', 'success'); nav('/beneficiaries'); } });
  if (isLoading) return <div className="page"><Card><Loading /></Card></div>;
  if (error || !b) return <div className="page"><ErrorState error={error} onRetry={refetch} /></div>;
  return (
    <div className="page">
      <PageHeader back={{ to: '/beneficiaries', label: 'Beneficiaries' }} title={b.name} subtitle={titleCase(b.category)} actions={<><Button variant="secondary" onClick={() => setEdit(true)}>Edit</Button><Button variant="ghost" onClick={() => setConfirmDelete(true)}>Remove</Button></>} />
      <div className="grid grid-main">
        <div className="stack">
          <Card title="Payment details">
            <dl className="dl">
              <dt>Account name</dt><dd>{b.accountName} {b.accountNameVerified && <StatusBadge status="success" label="Verified" />}</dd>
              <dt>Bank</dt><dd>{b.bankName}</dd>
              <dt>Account number</dt><dd className="mono">{b.accountNumberMasked}</dd>
              <dt>Narration</dt><dd>{b.narration ?? '—'}</dd>
              <dt>Added</dt><dd>{date(b.createdAt)}</dd>
              <dt>Total sent</dt><dd>{money(b.totalSent)}</dd>
            </dl>
          </Card>
          <Card title="Transfers" action={<Link to={`/transactions?beneficiaryId=${b.id}`}>Full history</Link>}>
            <TxList items={b.recentTransfers} empty={<p className="muted small">No transfers yet.</p>} />
          </Card>
        </div>
        <LinkedRuleCard rule={b.rule} destinationType="beneficiary" destinationId={b.id} />
      </div>
      <BeneficiaryForm open={edit} onClose={() => setEdit(false)} beneficiary={b} />
      <Modal title="Remove this beneficiary?" open={confirmDelete} onClose={() => setConfirmDelete(false)} footer={<><Button variant="secondary" onClick={() => setConfirmDelete(false)}>Cancel</Button><Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>Remove</Button></>}>
        <p>Past transfers stay in your history. If a split rule points here, delete it first so no salary is redirected silently.</p>
        {remove.error && <div className="mt-2"><Alert tone="danger">{(remove.error as Error).message}</Alert></div>}
      </Modal>
    </div>
  );
}
