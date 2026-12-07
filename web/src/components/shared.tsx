import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, newIdempotencyKey, post } from '../api/client';
import { money, dateTime, TX_TYPE, cycleLabel } from '../lib/format';
import { Alert, Button, Loading, Modal, StatusBadge, useToast } from './ui';

export function TxIcon({ type }: { type: string }) {
  const map: Record<string, [string, string]> = {
    salary_credit: ['tx-in', '↓'],
    beneficiary_transfer: ['tx-out', '↑'],
    wallet_allocation: ['tx-wallet', '◎'],
    wallet_to_salary: ['tx-move', '⇄'],
  };
  const [cls, ch] = map[type] ?? ['tx-move', '•'];
  return <span className={`tx-icon ${cls}`} aria-hidden>{ch}</span>;
}

export function TxAmount({ t }: { t: { type: string; amount: number; status: string } }) {
  const incoming = t.type === 'salary_credit';
  const struck = t.status === 'failed' || t.status === 'reversed';
  return (
    <span className={incoming ? 'amount-in' : 'amount-out'} style={struck ? { textDecoration: 'line-through', color: 'var(--muted)' } : undefined}>
      {incoming ? '+' : t.type === 'beneficiary_transfer' ? '−' : ''}
      {money(t.amount)}
    </span>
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
