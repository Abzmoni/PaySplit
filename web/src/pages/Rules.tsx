import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, del, get, patch, post } from '../api/client';
import { useMe } from '../api/session';
import { Alert, Button, Card, Empty, ErrorState, Icon, Loading, Modal, PALETTE, PageHeader, SearchBox, Segmented, SelectField, StatusBadge, TextField, useToast } from '../components/ui';
import { KycPrompt, RunNowButton, SKIP_REASON } from '../components/shared';
import { allocationLabel, calendarDate, dateTime, fromKobo, money, moneyShort, pct, titleCase, toBp, toKobo, EXEC_LABEL } from '../lib/format';

const HATCH = (c: string) => `repeating-linear-gradient(135deg, ${c} 0 3px, rgba(255,255,255,.18) 3px 5px)`;

export function RulesPage() {
  const [tab, setTab] = useState<'' | 'active' | 'paused' | 'draft'>('');
  const [q, setQ] = useState('');
  const { data: me } = useMe();
  const qc = useQueryClient();
  const nav = useNavigate();
  const toast = useToast();
  const rules = useQuery({ queryKey: ['rules', tab], queryFn: () => get(`/rules${tab ? `?status=${tab}` : ''}`) });
  const dash = useQuery({ queryKey: ['dashboard'], queryFn: () => get('/dashboard') });
  const [salary, setSalary] = useState('');
  const [editing, setEditing] = useState(false);
  const expected = me?.expectedSalaryAmount;
  useEffect(() => { if (expected && !salary) setSalary(fromKobo(expected)); }, [expected, salary]);
  const amount = toKobo(salary || '600000') ?? 0;
  const preview = useQuery({ queryKey: ['rules-preview', amount, rules.data?.length], queryFn: () => post('/rules/preview', { amount }), enabled: amount > 0 });
  const toggle = useMutation({
    mutationFn: (r: any) => post(`/rules/${r.id}/${r.status === 'active' ? 'pause' : 'activate'}`),
    onSuccess: (_d, r) => { qc.invalidateQueries(); toast(r.status === 'active' ? 'Rule paused' : 'Rule active', 'success'); },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const p = preview.data;
  const allocated = p ? p.salary - p.remaining : 0;
  const share = p && p.salary > 0 ? Math.round((allocated / p.salary) * 100) : 0;
  const byRule = new Map<string, any>((p?.allocations ?? []).map((a: any) => [a.ruleId, a]));
  const list = (rules.data ?? []).filter((r: any) => !q || `${r.name} ${r.destinationName}`.toLowerCase().includes(q.toLowerCase()));
  const colorOf = (i: number) => PALETTE[i % PALETTE.length];

  return (
    <div className="page">
      <PageHeader
        title="Split Rules"
        actions={<>{dash.data?.runNowAvailable && <RunNowButton variant="secondary" />}<Link to="/splits" className="btn btn-secondary">Split history</Link><Link to="/rules/new" className="btn btn-primary"><Icon name="plus" size={15} /> Add New Rule</Link></>}
      />
      {me && me.kycStatus !== 'approved' && <KycPrompt status={me.kycStatus} />}

      <section className="baseline" aria-label="Salary baseline">
        <div className="row-between wrap" style={{ alignItems: 'flex-start' }}>
          <div>
            <div className="tiny muted">Monthly Salary Baseline</div>
            {editing ? (
              <form className="row mt-1" onSubmit={(e) => { e.preventDefault(); setEditing(false); }}>
                <div className="input-group" style={{ width: 220 }}><span className="prefix" aria-hidden>₦</span><input className="input has-prefix" aria-label="Salary to preview" inputMode="decimal" value={salary} placeholder="600,000" onChange={(e) => setSalary(e.target.value)} autoFocus /></div>
                <Button size="sm" type="submit">Done</Button>
              </form>
            ) : (
              <div className="row" style={{ gap: 10 }}>
                <span className="amount">{moneyShort(amount)}</span>
                <button className="link-btn small" onClick={() => setEditing(true)}>Change</button>
              </div>
            )}
          </div>
          <div className="row" style={{ gap: 28 }}>
            <div className="right"><div className="tiny muted">Total Allocated</div><div className="strong" style={{ fontSize: 16 }}>{moneyShort(allocated)}</div></div>
            <div className="right"><div className="tiny muted">Spend Account Remainder</div><div className="strong" style={{ fontSize: 16, color: 'var(--success-text)' }}>{moneyShort(p?.remaining ?? amount)}</div></div>
          </div>
        </div>
        <div className="row-between small">
          <span className="muted">Allocation Progress: <strong style={{ color: 'var(--text)' }}>{share}% of Salary</strong></span>
          <span className="muted">{moneyShort(p?.remaining ?? amount)} unallocated</span>
        </div>
        <div className="alloc-bar" role="img" aria-label={p ? p.allocations.filter((a: any) => a.allocated > 0).map((a: any) => `${a.destinationName} ${money(a.allocated)}`).join(', ') : 'No allocations'}>
          {p?.allocations.filter((a: any) => a.allocated > 0).map((a: any, i: number) => (
            <span key={a.ruleId} style={{ width: `${(a.allocated / p.salary) * 100}%`, background: i % 3 === 2 ? HATCH(colorOf(i)) : colorOf(i) }} />
          ))}
        </div>
        <div className="legend">
          {p?.allocations.map((a: any, i: number) => <span key={a.ruleId}><i style={{ background: a.allocated > 0 ? colorOf(i) : '#cbd5e1' }} />{a.destinationName}{a.outcome === 'skip' ? ` (${SKIP_REASON[a.skipReason] ?? 'skipped'})` : ''}</span>)}
          <span><i style={{ background: '#e5e7eb' }} />Spend Balance</span>
        </div>
        {dash.data?.expectedSalary ? (
          <p className="tiny muted">Next split expected around {calendarDate(dash.data.expectedSalary.date)}. Rules run in priority order (1 first) once salary is confirmed in your account.</p>
        ) : (
          <p className="tiny muted">Set your expected salary day in <Link to="/settings">Profile &amp; Setting</Link> to see when your next split is due.</p>
        )}
      </section>

      <Card>
        <div className="toolbar">
          <h2>All Salary Rules</h2>
          <div className="tools">
            <SearchBox value={q} onChange={setQ} label="Search rules" />
            <Segmented label="Filter rules" value={tab} onChange={setTab} options={[{ value: '', label: 'All' }, { value: 'active', label: 'Active' }, { value: 'paused', label: 'Paused' }, { value: 'draft', label: 'Draft' }]} />
          </div>
        </div>
        {rules.isLoading && <div className="inset"><Loading /></div>}
        {rules.error && <ErrorState error={rules.error} onRetry={rules.refetch} />}
        {rules.data?.length === 0 && (
          <div className="inset">
            <Empty icon="⚖️" title={tab ? `No ${tab} rules` : 'No split rules yet'} action={!tab && <Link to="/rules/new" className="btn btn-primary">Create your first rule</Link>}>
              A rule sends a fixed amount or a percentage of each salary to one wallet or beneficiary.
            </Empty>
          </div>
        )}
        {list.length > 0 && (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th className="chk"><input type="checkbox" aria-label="Select all" /></th><th>Rule Name</th><th>Destination</th><th>Method</th><th>Priority</th><th>Status</th><th>Allocated This Month</th><th className="right">Action</th></tr></thead>
              <tbody>
                {list.map((r: any) => {
                  const a = byRule.get(r.id);
                  return (
                    <tr key={r.id} className="clickable" onClick={() => nav(`/rules/${r.id}`)}>
                      <td className="chk" onClick={(e) => e.stopPropagation()}><input type="checkbox" aria-label={`Select ${r.name}`} /></td>
                      <td><Link to={`/rules/${r.id}`} style={{ color: 'var(--text)' }} onClick={(e) => e.stopPropagation()}>{r.name}</Link>{r.blockedReason && <div className="tiny" style={{ color: 'var(--warning)' }}>{r.blockedReason}</div>}</td>
                      <td>{r.destinationName} <span className="muted">({r.destinationType === 'wallet' ? 'wallet' : 'beneficiary'})</span></td>
                      <td className="nowrap">{r.method === 'fixed' ? money(r.fixedAmount).replace(/\.00$/, '') : pct(r.percentBp)}</td>
                      <td><span className="prio" aria-label={`Priority ${r.priority}`}>{r.priority}</span></td>
                      <td><StatusBadge status={r.status} /></td>
                      <td className="strong nowrap">{a ? (a.outcome === 'allocate' ? money(a.allocated).replace(/\.00$/, '') : <span className="muted small">{SKIP_REASON[a.skipReason] ?? 'Skipped'}</span>) : <span className="muted">—</span>}</td>
                      <td className="right nowrap" onClick={(e) => e.stopPropagation()}>
                        {r.status !== 'draft' && <button className="act-btn" onClick={() => toggle.mutate(r)} aria-label={`${r.status === 'active' ? 'Pause' : 'Resume'} ${r.name}`} title={r.status === 'active' ? 'Pause' : 'Resume'}><Icon name={r.status === 'active' ? 'pause' : 'play'} /></button>}
                        <Link className="act-btn" to={`/rules/${r.id}/edit`} aria-label={`Edit ${r.name}`}><Icon name="edit" /></Link>
                        <Link className="act-btn del" to={`/rules/${r.id}?delete=1`} aria-label={`Delete ${r.name}`}><Icon name="trash" /></Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {rules.data && rules.data.length > 0 && <div className="table-foot"><span>Showing {list.length} of {rules.data.length} rules</span><span>Allocated amounts are a preview on {moneyShort(amount)}</span></div>}
      </Card>
    </div>
  );
}

export function RuleBuilderPage() {
  const { id } = useParams();
  const editing = Boolean(id);
  const [params] = useSearchParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const { data: me } = useMe();
  const existing = useQuery({ queryKey: ['rule', id], queryFn: () => get(`/rules/${id}`), enabled: editing });
  const wallets = useQuery({ queryKey: ['wallets'], queryFn: () => get('/wallets') });
  const bens = useQuery({ queryKey: ['beneficiaries'], queryFn: () => get('/beneficiaries') });
  const [form, setForm] = useState({
    name: '',
    destinationType: (params.get('destinationType') as 'wallet' | 'beneficiary') ?? 'wallet',
    destinationId: params.get('destinationId') ?? '',
    method: 'fixed' as 'fixed' | 'percentage',
    amount: '',
    percent: '',
    priority: '1',
  });
  const [step, setStep] = useState<'form' | 'review'>('form');
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState<'draft' | 'activate' | null>(null);

  useEffect(() => {
    const r = existing.data;
    if (r) setForm({ name: r.name, destinationType: r.destinationType, destinationId: r.destinationId, method: r.method, amount: fromKobo(r.fixedAmount), percent: r.percentBp ? String(r.percentBp / 100) : '', priority: String(r.priority) });
  }, [existing.data]);

  const options = form.destinationType === 'wallet' ? wallets.data ?? [] : bens.data ?? [];
  const dest = options.find((d: any) => d.id === form.destinationId);
  // Destinations with an existing rule are sent to that rule instead (one rule per destination).
  const takenRule = !editing && dest?.rule ? dest.rule : null;
  useEffect(() => {
    if (!editing && dest && !form.name) setForm((f) => ({ ...f, name: dest.name }));
  }, [dest, editing, form.name]);

  const fixedKobo = toKobo(form.amount);
  const bp = toBp(form.percent);
  const allocErr = form.method === 'fixed' ? (form.amount && (!fixedKobo || fixedKobo <= 0) ? 'Enter an amount greater than zero' : undefined) : form.percent && !bp ? 'Enter a percentage between 0.01 and 100' : undefined;
  const complete = form.name.trim() && form.destinationId && !takenRule && (form.method === 'fixed' ? fixedKobo && fixedKobo > 0 : bp);
  const verified = me?.kycStatus === 'approved';

  const save = async (activate: boolean) => {
    setBusy(activate ? 'activate' : 'draft');
    setError(null);
    const alloc = { method: form.method, fixedAmount: form.method === 'fixed' ? fixedKobo : null, percentBp: form.method === 'percentage' ? bp : null, priority: Number(form.priority) };
    try {
      let ruleId = id;
      if (editing) {
        await patch(`/rules/${id}`, { name: form.name, ...alloc });
        if (activate && existing.data.status !== 'active') await post(`/rules/${id}/activate`);
      } else {
        ruleId = (await post('/rules', { name: form.name, destinationType: form.destinationType, destinationId: form.destinationId, activate, ...alloc })).id;
      }
      await qc.invalidateQueries();
      toast(activate ? 'Rule saved and active' : editing ? 'Rule updated' : 'Draft saved', 'success');
      nav(`/rules/${ruleId}`);
    } catch (err) {
      setError(err as ApiError);
      setStep('form');
    } finally {
      setBusy(null);
    }
  };

  if (editing && existing.isLoading) return <div className="page"><Card><Loading /></Card></div>;
  return (
    <div className="page">
      <PageHeader back={{ to: editing ? `/rules/${id}` : '/rules', label: 'Split Rules' }} title={editing ? 'Reconfigure rule' : 'New split rule'} subtitle={step === 'form' ? 'Step 1 of 2 · Details' : 'Step 2 of 2 · Review'} />
      {error && <div style={{ marginBottom: 16 }}><Alert tone="danger" title="Couldn’t save the rule">{error.message}{error.code === 'rule_exists' && error.details?.ruleId && <> <Link to={`/rules/${error.details.ruleId}/edit`}>Reconfigure the existing rule</Link>.</>}</Alert></div>}
      {step === 'form' ? (
        <Card className="narrow">
          <form className="form" onSubmit={(e) => { e.preventDefault(); if (complete) setStep('review'); }}>
            {!editing && (
              <>
                <div className="field">
                  <span className="label" id="dt-label">Destination type</span>
                  <div className="segmented" role="group" aria-labelledby="dt-label">
                    {(['wallet', 'beneficiary'] as const).map((t) => (
                      <button type="button" key={t} aria-pressed={form.destinationType === t} onClick={() => setForm({ ...form, destinationType: t, destinationId: '' })}>{t === 'wallet' ? 'Wallet' : 'Beneficiary'}</button>
                    ))}
                  </div>
                </div>
                <SelectField
                  label="Destination"
                  required
                  value={form.destinationId}
                  onChange={(e) => setForm({ ...form, destinationId: e.target.value, name: '' })}
                  placeholder={options.length ? `Select a ${form.destinationType}` : `No ${form.destinationType}s yet`}
                  options={options.map((d: any) => ({ value: d.id, label: `${d.name}${d.rule ? ' (has a rule)' : ''}` }))}
                  hint={<Link to={form.destinationType === 'wallet' ? '/wallets?new=1' : '/beneficiaries?new=1'}>+ Add a new {form.destinationType}</Link>}
                />
                {takenRule && <Alert tone="info" title="This destination already has a rule" action={<Link className="btn btn-secondary btn-sm" to={`/rules/${takenRule.id}/edit`}>Reconfigure it</Link>}>Each wallet or beneficiary can have one rule.</Alert>}
              </>
            )}
            <TextField label="Rule name" required maxLength={40} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Send to Mum" />
            <div className="field">
              <span className="label" id="m-label">Allocation method</span>
              <div className="segmented" role="group" aria-labelledby="m-label">
                <button type="button" aria-pressed={form.method === 'fixed'} onClick={() => setForm({ ...form, method: 'fixed' })}>Fixed amount</button>
                <button type="button" aria-pressed={form.method === 'percentage'} onClick={() => setForm({ ...form, method: 'percentage' })}>Percentage</button>
              </div>
            </div>
            {form.method === 'fixed' ? (
              <TextField label="Amount each payday" required prefix="₦" inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} error={allocErr} hint="If there isn’t enough left when this rule’s turn comes, it is skipped rather than part-paid." />
            ) : (
              <TextField label="Percentage of salary" required suffix="%" inputMode="decimal" value={form.percent} onChange={(e) => setForm({ ...form, percent: e.target.value })} error={allocErr} hint="Calculated on the full salary received, before other rules. Rounded down to the kobo." />
            )}
            <SelectField label="Priority" required value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })} options={Array.from({ length: 10 }, (_, i) => ({ value: String(i + 1), label: `${i + 1}${i === 0 ? ' (runs first)' : i === 9 ? ' (runs last)' : ''}` }))} hint="Ties run in the order rules were created." />
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <Button variant="secondary" type="button" onClick={() => nav(-1)}>Cancel</Button>
              <Button type="submit" disabled={!complete}>Review rule</Button>
            </div>
          </form>
        </Card>
      ) : (
        <Card title="Review your rule" className="narrow">
          <dl className="dl">
            <dt>Rule name</dt><dd>{form.name}</dd>
            <dt>Destination</dt><dd>{dest?.name ?? existing.data?.destinationName} <span className="muted">({form.destinationType === 'wallet' ? 'Wallet' : 'Beneficiary'}{dest?.category ? ` · ${titleCase(dest.category)}` : ''})</span></dd>
            <dt>Allocation</dt><dd>{form.method === 'fixed' ? money(fixedKobo) : `${pct(bp)} of each salary`}</dd>
            <dt>Priority</dt><dd>{form.priority}</dd>
            {form.method === 'percentage' && <><dt>Example</dt><dd>On ₦600,000 this sends {money(Math.floor((60_000_000 * (bp ?? 0)) / 10_000))}</dd></>}
          </dl>
          {!verified && <div className="mt-3"><Alert tone="warning" title="Identity verification needed to activate">You can save this as a draft now. It will be able to run once you’re verified.</Alert></div>}
          <div className="row mt-3 wrap" style={{ justifyContent: 'flex-end' }}>
            <Button variant="ghost" onClick={() => setStep('form')}>Back</Button>
            {(!editing || existing.data?.status !== 'active') && <Button variant="secondary" loading={busy === 'draft'} onClick={() => save(false)}>{editing ? 'Save changes' : 'Save as draft'}</Button>}
            <Button loading={busy === 'activate'} disabled={!verified} onClick={() => save(true)}>{editing && existing.data?.status === 'active' ? 'Save changes' : 'Confirm and activate'}</Button>
          </div>
        </Card>
      )}
    </div>
  );
}

export function RuleDetailPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const { data: r, isLoading, error, refetch } = useQuery({ queryKey: ['rule', id], queryFn: () => get(`/rules/${id}`) });
  const [params, setParams] = useSearchParams();
  const confirmDelete = params.get('delete') === '1';
  const setConfirmDelete = (v: boolean) => setParams(v ? { delete: '1' } : {});
  const action = useMutation({
    mutationFn: (a: 'activate' | 'pause' | 'delete') => (a === 'delete' ? del(`/rules/${id}`) : post(`/rules/${id}/${a}`)),
    onSuccess: (_d, a) => {
      qc.invalidateQueries();
      toast(a === 'delete' ? 'Rule deleted. Past splits are kept.' : a === 'pause' ? 'Rule paused' : 'Rule active', 'success');
      if (a === 'delete') nav('/rules');
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const destLink = useMemo(() => (r ? `/${r.destinationType === 'wallet' ? 'wallets' : 'beneficiaries'}/${r.destinationId}` : '#'), [r]);
  if (isLoading) return <div className="page"><Card><Loading /></Card></div>;
  if (error || !r) return <div className="page"><ErrorState error={error} onRetry={refetch} /></div>;
  return (
    <div className="page">
      <PageHeader
        back={{ to: '/rules', label: 'Split Rules' }}
        title={r.name}
        subtitle={<>Sends {allocationLabel(r)} to <Link to={destLink}>{r.destinationName}</Link></>}
        actions={
          <>
            <Link to={`/rules/${r.id}/edit`} className="btn btn-secondary">Reconfigure</Link>
            {r.status === 'active' ? (
              <Button variant="secondary" loading={action.isPending} onClick={() => action.mutate('pause')}>Pause</Button>
            ) : (
              <Button loading={action.isPending} onClick={() => action.mutate('activate')}>{r.status === 'draft' ? 'Activate' : 'Resume'}</Button>
            )}
            <Button variant="ghost" onClick={() => setConfirmDelete(true)}>Delete</Button>
          </>
        }
      />
      <div className="grid grid-main">
        <Card title="Execution history" flush>
          {r.executions.length === 0 ? (
            <Empty icon="🕑" title="Hasn’t run yet">This rule will run the next time salary arrives{r.status !== 'active' ? ', once it’s active' : ''}.</Empty>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Date</th><th>Split</th><th className="right">Requested</th><th className="right">Allocated</th><th>Status</th></tr></thead>
                <tbody>
                  {r.executions.map((e: any) => (
                    <tr key={e.executionId} className="clickable" onClick={() => nav(`/splits/${e.executionId}`)}>
                      <td>{dateTime(e.executedAt)}<div className="tiny muted">{titleCase(e.trigger)}</div></td>
                      <td><Link to={`/splits/${e.executionId}`} className="mono">{e.executionReference.slice(-12)}</Link></td>
                      <td className="right">{money(e.requested)}</td>
                      <td className="right">{money(e.allocated)}</td>
                      <td><StatusBadge status={e.status} label={e.status === 'skipped' ? SKIP_REASON[e.skipReason] : undefined} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <Card title="Configuration">
          <dl className="dl" style={{ gridTemplateColumns: '120px 1fr' }}>
            <dt>Status</dt><dd><StatusBadge status={r.status} /></dd>
            <dt>Destination</dt><dd><Link to={destLink}>{r.destinationName}</Link></dd>
            <dt>Method</dt><dd>{r.method === 'fixed' ? 'Fixed amount' : 'Percentage'}</dd>
            <dt>Value</dt><dd>{r.method === 'fixed' ? money(r.fixedAmount) : pct(r.percentBp)}</dd>
            <dt>Priority</dt><dd>{r.priority}</dd>
            <dt>Updated</dt><dd>{dateTime(r.updatedAt)}</dd>
          </dl>
          {r.blockedReason && <div className="mt-2"><Alert tone="warning">{r.blockedReason}</Alert></div>}
        </Card>
      </div>
      <Modal title="Delete this rule?" open={confirmDelete} onClose={() => setConfirmDelete(false)} footer={<><Button variant="secondary" onClick={() => setConfirmDelete(false)}>Cancel</Button><Button variant="danger" loading={action.isPending} onClick={() => action.mutate('delete')}>Delete rule</Button></>}>
        <p>Future salaries won’t be split by this rule. Past split records stay in your history.</p>
      </Modal>
    </div>
  );
}

export { EXEC_LABEL };
