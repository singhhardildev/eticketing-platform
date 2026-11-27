import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router';
import { ApiError, api } from '@/api/client';
import { Brand } from './Brand';
import { BookIcon, ChartIcon, ListIcon, ReceiptIcon, SendIcon } from './Icons';
import { ErrorState, Spinner } from './ui';

const NAV = [
  { to: '/admin', label: 'Transactions', icon: ListIcon, end: true },
  { to: '/admin/ledger', label: 'Ledger', icon: BookIcon, end: false },
  { to: '/admin/orders', label: 'Orders', icon: ReceiptIcon, end: false },
  { to: '/admin/stock', label: 'Ticket stock', icon: ChartIcon, end: false },
  { to: '/admin/deliveries', label: 'Deliveries', icon: SendIcon, end: false },
];

/**
 * Every backoffice page sits behind the session check.
 * - no session (401) or a session that may not use the backoffice (403): straight to sign-in
 * - anything else (network error, timeout, server error): say so, with a retry, never an endless spinner
 */
export function AdminLayout() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false });
  const signedOut = me.error instanceof ApiError && (me.error.status === 401 || me.error.status === 403);

  useEffect(() => {
    if (signedOut) void navigate('/admin/login', { replace: true });
  }, [signedOut, navigate]);

  const logout = useMutation({
    mutationFn: api.logout,
    onSettled: () => {
      queryClient.clear();
      void navigate('/admin/login');
    },
  });

  return (
    <div className="paper">
      <nav className="sidebar" aria-label="Backoffice">
        <Brand to="/admin" label="Backoffice" />
        <div className="sidenav">
          {NAV.map(({ to, label, icon: Icon, end }) => (
            <NavLink key={to} to={to} end={end} className="sidenav-link">
              <Icon size={18} />
              {label}
            </NavLink>
          ))}
        </div>
        <div className="sidebar-user">
          <span>{me.data?.email ?? 'Not signed in'}</span>
          {me.isSuccess ? (
            <button type="button" className="link-btn" onClick={() => logout.mutate()}>
              Sign out
            </button>
          ) : (
            <Link to="/admin/login">Sign in</Link>
          )}
        </div>
      </nav>
      <main className="admin-main">
        {me.isSuccess ? <Outlet /> : null}
        {me.isPending || signedOut ? <Spinner label="Checking your session" /> : null}
        {me.isError && !signedOut ? (
          <div className="session-error">
            <ErrorState error={me.error} onRetry={() => void me.refetch()} />
            <Link to="/admin/login">Go to the sign-in page</Link>
          </div>
        ) : null}
      </main>
    </div>
  );
}
