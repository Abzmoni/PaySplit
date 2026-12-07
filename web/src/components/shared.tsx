import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, newIdempotencyKey, post } from '../api/client';
import { money, dateTime, stamp, TX_TYPE, TX_CATEGORY, cycleLabel } from '../lib/format';
import { Alert, Button, Icon, Loading, Modal, StatusBadge, useToast } from './ui';

export function TxIcon({ type, small }: { type: string; small?: boolean }) {
  const map: Record<string, [string, string]> = {
    salary_credit: ['tx-in', '↓'],
    beneficiary_transfer: ['tx-out', '↗'],
    wallet_allocation: ['tx-wallet', '◎'],
    wallet_to_salary: ['tx-move', '⇄'],
  };
  const [cls, ch] = map[type] ?? ['tx-move', '•'];
  return <span className={`tx-icon ${small ? 'sm' : ''} ${cls}`} aria-hidden>{ch}</span>;
}

export function TxAmount({ t }: { t: { type: string; amount: number; status: string } }) {
  const incoming = t.type === 'salary_credit' || t.type === 'wallet_to_salary';
  const struck = t.status === 'failed' || t.status === 'reversed';
  const cls = incoming ? 'amount-in' : t.type === 'beneficiary_transfer' ? 'amount-out' : 'amount-wallet';
  return (
    <span className={cls} style={struck ? { textDecoration: 'line-through', color: 'var(--muted)' } : undefined}>
      {incoming ? '+' : t.type === 'beneficiary_transfer' ? '-' : ''}
      {money(t.amount)}
    </span>
  );
}

/** Transactions as the designs' table: reference, destination, category pill, date, status, amount. */
export function TxTable({ items, empty, showRef = true }: { items: any[]; empty?: React.ReactNode; showRef?: boolean }) {
  const nav = useNavigate();
  if (!items.length) return <>{empty}</>;
  return (
    <div className="table-wrap">
      <table className="table tx">
        <thead>
          <tr>
            <th className="chk"><input type="checkbox" aria-label="Select all" /></th>
            {showRef && <th className="hide-sm">Reference</th>}
            <th>Destination / Rule</th>
            <th>Category</th>
            <th>Date</th>
            <th>Status</th>
            <th>Amount</th>
            <th aria-label="Open" />
          </tr>
        </thead>
        <tbody>
          {items.map((t) => (
            <tr key={t.id} className="clickable" onClick={() => nav(`/transactions/${t.id}`)}>
              <td className="chk" onClick={(e) => e.stopPropagation()}><input type="checkbox" aria-label={`Select ${t.description}`} /></td>
              {showRef && <td className="hide-sm nowrap">{t.reference}</td>}
              <td className="c-dest"><div className="row" style={{ gap: 8 }}><TxIcon type={t.type} small /><Link to={`/transactions/${t.id}`} className="truncate" style={{ color: 'var(--text)', maxWidth: 210, display: 'block' }} onClick={(e) => e.stopPropagation()}>{t.description}</Link></div></td>
              <td className="c-cat"><span className="pill">{TX_CATEGORY[t.type] ?? t.type}</span></td>
              <td className="c-date nowrap">{stamp(t.createdAt)}</td>
              <td className="c-status"><StatusBadge status={t.status} /></td>
              <td className="c-amt nowrap"><TxAmount t={t} /></td>
              <td className="c-go right"><Icon name="chevron-right" size={16} className="chev" /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function TxList({ items, empty }: { items: any[]; empty?: React.ReactNode }) {
  if (!items.length) return <>{empty}</>;
  return (
    <ul className="list">
      {items.map((t) => (
        <li className="list-item" key={t.id}>
          <TxIcon type={t.type} />
          <div className="grow">
            <Link to={`/transactions/${t.id}`} className="strong truncate" style={{ display: 'block', color: 'var(--text)' }}>{t.description}</Link>
            <span className="small muted">{TX_TYPE[t.type]} · {dateTime(t.createdAt)}</span>
          </div>
          <div className="right">
            <TxAmount t={t} />
            <div className="mt-1"><StatusBadge status={t.status} /></div>
          </div>
        </li>
      ))}
    </ul>
  );
}

export const SKIP_REASON: Record<string, string> = {
  insufficient_funds: 'Skipped: insufficient funds',
  limit_exceeded: 'Skipped: over your transfer limit',
  zero_amount: 'Skipped: amount rounds to zero',
};

/** Run Now: review the plan, then confirm. One idempotency key per opened review. */
export function RunNowButton({ variant = 'primary', label = 'Run split now' }: { variant?: 'primary' | 'secondary' | 'on-dark'; label?: string }) {
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState(newIdempotencyKey);
  const qc = useQueryClient();
  const nav = useNavigate();
  const toast = useToast();
  const preview = useQuery({ queryKey: ['run-now'], queryFn: () => get('/splits/run-now'), enabled: open });
  const run = useMutation({
    mutationFn: () => post('/splits/run-now', { receiptId: preview.data.receipt.id }, { idempotencyKey: key }),
    onSuccess: (r) => {
      qc.invalidateQueries();
      setOpen(false);
      toast('Split started. Transfers update as the bank confirms them.', 'success');
      nav(`/splits/${r.executionId}`);
    },
  });
  const p = preview.data;
  return (
    <>
      <Button variant={variant} onClick={() => { setKey(newIdempotencyKey()); setOpen(true); }}>{label}</Button>
      <Modal
        title="Review manual split"
        open={open}
        onClose={() => setOpen(false)}
        size="lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={() => run.mutate()} loading={run.isPending} disabled={!p?.eligible}>Confirm and run</Button>
          </>
        }
      >
        {preview.isLoading && <Loading />}
        {preview.error && <Alert tone="danger">{(preview.error as Error).message}</Alert>}
        {run.error && <Alert tone="danger">{(run.error as Error).message}</Alert>}
        {p && !p.eligible && <Alert tone="info" title="Nothing to split">{p.reason}</Alert>}
        {p?.receipt && p.plan && (
          <div className="stack">
            <p className="small muted">
              Salary payment of <strong>{money(p.receipt.amount)}</strong> received {dateTime(p.receipt.receivedAt)} ({cycleLabel(p.receipt.payCycle)}).{' '}
              {p.receipt.note}
            </p>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>#</th><th>Rule</th><th>Destination</th><th className="right">Will allocate</th><th>Outcome</th></tr></thead>
                <tbody>
                  {p.plan.allocations.map((a: any) => (
                    <tr key={a.ruleId}>
                      <td>{a.priority}</td>
                      <td>{a.ruleName}</td>
                      <td>{a.destinationName}</td>
                      <td className="right">{money(a.outcome === 'allocate' ? a.allocated : 0)}<div className="tiny muted">requested {money(a.requested)}</div></td>
                      <td>{a.outcome === 'allocate' ? <StatusBadge status="success" label={a.destinationType === 'wallet' ? 'To wallet' : 'Transfer'} /> : <StatusBadge status="skipped" label={SKIP_REASON[a.skipReason] ?? 'Skipped'} />}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="row-between strong"><span>Total to allocate</span><span>{money(p.plan.totalAllocated)}</span></div>
            <div className="row-between muted"><span>Stays in salary account</span><span>{money(p.plan.remaining)}</span></div>
            <p className="tiny muted">This payment can only be split once. Bank transfers can take a few moments to confirm.</p>
          </div>
        )}
      </Modal>
    </>
  );
}

export function KycPrompt({ status }: { status: string }) {
  if (status === 'approved') return null;
  const msg: Record<string, string> = {
    not_started: 'Verify your identity to get your salary account and turn on automatic splits.',
    in_progress: 'Your ID was found. Finish the liveness selfie to complete verification.',
    action_required: 'We need you to retry part of your identity verification.',
    pending_review: 'Your verification is being reviewed. We’ll email you when it’s done.',
    rejected: 'We could not verify your identity. Contact support to continue.',
  };
  return (
    <Alert tone={status === 'rejected' ? 'danger' : 'warning'} title="Money movement is locked" action={status !== 'pending_review' && status !== 'rejected' ? <Link className="btn btn-primary btn-sm" to="/onboarding">Continue verification</Link> : undefined}>
      {msg[status] ?? msg.not_started}
    </Alert>
  );
}
