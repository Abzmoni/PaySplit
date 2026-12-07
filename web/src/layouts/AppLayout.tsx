import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../api/client';
import { useMe, useMeta } from '../api/session';
import { dateTime } from '../lib/format';
import { Loading } from '../components/ui';

export function BrandMark({ size = 32 }: { size?: number }) {
  return (
    <svg className="brand-mark" width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <rect width="32" height="32" rx="9" fill="#1a85dc" />
      <path d="M9 23V9h7.5a4.5 4.5 0 0 1 0 9H9" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M17.5 23H24" stroke="#bfe0fb" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

function useClickOutside(ref: React.RefObject<HTMLElement | null>, onOut: () => void) {
  useEffect(() => {
    const fn = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && onOut();
    document.addEventListener('mousedown', fn);
    return () => document.removeEventListener('mousedown', fn);
  }, [ref, onOut]);
}

function Notifications() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useClickOutside(ref, () => setOpen(false));
  const qc = useQueryClient();
  const nav = useNavigate();
  const { data } = useQuery({ queryKey: ['notifications', 'menu'], queryFn: () => get('/notifications?pageSize=8'), refetchInterval: 20_000 });
  const readAll = useMutation({ mutationFn: () => post('/notifications/read-all'), onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }) });
  const unread = data?.unread ?? 0;
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button className="icon-btn" aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" /><path d="M13.7 21a2 2 0 0 1-3.4 0" /></svg>
        {unread > 0 && <span className="dot">{unread > 9 ? '9+' : unread}</span>}
      </button>
      {open && (
        <div className="dropdown notif-panel" role="dialog" aria-label="Notifications">
          <div className="row-between" style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)' }}>
            <h3>Notifications</h3>
            <div className="row">
              {unread > 0 && <button className="link-btn small" onClick={() => readAll.mutate()}>Mark all read</button>}
              <Link className="small" to="/notifications" onClick={() => setOpen(false)}>View all</Link>
            </div>
          </div>
          {!data?.items?.length && <p className="muted small" style={{ padding: 16 }}>You’re all caught up.</p>}
          {data?.items?.map((n: any) => (
            <button
              key={n.id}
              className={`notif ${n.read ? '' : 'unread'}`}
              style={{ width: '100%', border: 0, borderBottom: '1px solid var(--border)', textAlign: 'left', cursor: 'pointer', background: undefined }}
              onClick={() => {
                post(`/notifications/${n.id}/read`).then(() => qc.invalidateQueries({ queryKey: ['notifications'] }));
                setOpen(false);
                if (n.link) nav(n.link);
              }}
            >
              <span aria-hidden>{n.severity === 'success' ? '✅' : n.severity === 'error' ? '⛔' : n.severity === 'warning' ? '⚠️' : '🔔'}</span>
              <span>
                <span className="strong small" style={{ display: 'block', color: 'var(--text)' }}>{n.title}</span>
                <span className="small muted">{n.body}</span>
                <span className="tiny muted" style={{ display: 'block' }}>{dateTime(n.createdAt)}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ProfileMenu() {
  const { data: me } = useMe();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useClickOutside(ref, () => setOpen(false));
  const qc = useQueryClient();
  const nav = useNavigate();
  const { data: account } = useQuery({ queryKey: ['salary-account'], queryFn: () => get('/salary-account'), enabled: Boolean(me?.emailVerified) });
  const logout = async () => {
    await post('/auth/logout').catch(() => {});
    qc.clear();
    nav('/login');
  };
  if (!me) return null;
  const initials = `${me.firstName[0] ?? ''}${me.lastName[0] ?? ''}`.toUpperCase();
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button className="menu-btn" aria-label={`Account menu for ${me.firstName} ${me.lastName}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="avatar" aria-hidden>{initials}</span>
        <span className="hide-sm small">{me.firstName}</span>
      </button>
      {open && (
        <div className="dropdown" role="menu">
          <div style={{ padding: '10px 12px 12px', borderBottom: '1px solid var(--border)', marginBottom: 6 }}>
            <div className="strong">{me.firstName} {me.lastName}</div>
            <div className="small muted truncate">{me.email}</div>
            {account?.status === 'active' && (
              <div className="small mt-1">
                <span className="muted">Salary account: </span>
                <span className="mono">{account.accountNumber}</span> · {account.bankName}
              </div>
            )}
          </div>
          <Link role="menuitem" to="/settings" onClick={() => setOpen(false)}>Settings</Link>
          <Link role="menuitem" to="/notifications" onClick={() => setOpen(false)}>Notifications</Link>
          <button role="menuitem" className="item" onClick={logout}>Sign out</button>
        </div>
      )}
    </div>
  );
}

export function SandboxBanner() {
  const { data } = useMeta();
  return (
    <div className="sandbox-banner" role="note">
      Sandbox environment: payments and identity checks use provider test modes{data?.providers.paymentsSimulated ? ' (local simulator)' : ''}. No real money moves.
    </div>
  );
}

const NAV = [
  { to: '/dashboard', label: 'Dashboard' },
  { to: '/rules', label: 'Split rules' },
  { to: '/splits', label: 'Split history' },
  { to: '/wallets', label: 'Wallets' },
  { to: '/beneficiaries', label: 'Beneficiaries' },
  { to: '/transactions', label: 'Transactions' },
];

export function AppLayout() {
  const { data: me, isLoading } = useMe();
  const loc = useLocation();
  const [navOpen, setNavOpen] = useState(false);
  useEffect(() => setNavOpen(false), [loc.pathname]);
  if (isLoading) return <div className="center-screen"><Loading /></div>;
  if (!me) return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname)}`} replace />;
  if (!me.emailVerified) return <Navigate to="/verify-email" replace />;
  return (
    <>
      <a href="#main" className="skip-link">Skip to content</a>
      <SandboxBanner />
      <header className="topbar">
        <div className="topbar-inner">
          <button className="icon-btn mobile-nav-toggle" aria-label="Menu" aria-expanded={navOpen} onClick={() => setNavOpen((o) => !o)}>☰</button>
          <Link to="/dashboard" className="brand"><BrandMark /> PaySplit</Link>
          <nav className={`nav ${navOpen ? 'open' : ''}`} aria-label="Main">
            {NAV.map((n) => <NavLink key={n.to} to={n.to}>{n.label}</NavLink>)}
          </nav>
          <div className="topbar-actions">
            <Notifications />
            <ProfileMenu />
          </div>
        </div>
      </header>
      <main id="main" tabIndex={-1}>
        <Outlet />
      </main>
    </>
  );
}
