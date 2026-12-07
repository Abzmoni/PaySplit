import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../api/client';
import { useMe, useMeta } from '../api/session';
import { dateTime } from '../lib/format';
import { Icon, Loading, PageHeadSlot } from '../components/ui';

/** The PaySplit mark: a rounded tile split by a diagonal slash. */
export function BrandMark({ size = 28, color = '#2c9cf0' }: { size?: number; color?: string }) {
  return (
    <svg className="brand-mark" width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <path d="M11 3h10l8 8v10l-8 8H11l-8-8V11Z" fill={color} transform="rotate(22.5 16 16)" />
      <path d="M25 4 7 28" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" />
      <path d="M27.5 1.5 25 4M7 28l-2.5 3" stroke={color} strokeWidth="2.6" strokeLinecap="round" />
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
        <Icon name="bell" size={17} />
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
          <Link role="menuitem" to="/settings" onClick={() => setOpen(false)}>Profile &amp; Setting</Link>
          <Link role="menuitem" to="/splits" onClick={() => setOpen(false)}>Split history</Link>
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
  { to: '/dashboard', label: 'Dashboard', match: ['/dashboard', '/onboarding'] },
  { to: '/transactions', label: 'Transactions', match: ['/transactions'] },
  { to: '/wallets', label: 'Destination', match: ['/wallets', '/beneficiaries'] },
  { to: '/rules', label: 'Split Rules', match: ['/rules', '/splits'] },
];

export function AppLayout() {
  const { data: me, isLoading } = useMe();
  const loc = useLocation();
  const [navOpen, setNavOpen] = useState(false);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const nav = useNavigate();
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
          <button className="icon-btn mobile-nav-toggle" aria-label="Menu" aria-expanded={navOpen} onClick={() => setNavOpen((o) => !o)}><Icon name="menu" size={17} /></button>
          <Link to="/dashboard" className="brand"><BrandMark /> Paysplit</Link>
          <nav className={`nav ${navOpen ? 'open' : ''}`} aria-label="Main">
            {NAV.map((n) => {
              const active = n.match.some((m) => loc.pathname.startsWith(m));
              return <Link key={n.to} to={n.to} className={active ? 'active' : ''} aria-current={active ? 'page' : undefined}>{n.label}</Link>;
            })}
          </nav>
          <div className="topbar-actions">
            <button className="icon-btn" aria-label="Search transactions" onClick={() => nav('/transactions?focus=search')}><Icon name="search" size={17} /></button>
            <Notifications />
            <ProfileMenu />
          </div>
        </div>
      </header>
      <main id="main" tabIndex={-1}>
        <div className="page-head-slot" ref={setSlot} />
        <PageHeadSlot.Provider value={slot}>
          <Outlet />
        </PageHeadSlot.Provider>
      </main>
    </>
  );
}
