import { NavLink, Outlet } from 'react-router';
import { Brand } from './Brand';

export function CustomerLayout() {
  return (
    <div className="night">
      <header className="topbar">
        <div className="wrap topbar-row">
          <Brand />
          <nav className="topnav" aria-label="Main">
            <NavLink to="/" end>
              Tickets
            </NavLink>
            <NavLink to="/admin">Backoffice</NavLink>
          </nav>
        </div>
      </header>
      <main className="wrap page">
        <Outlet />
      </main>
      <footer className="footer">
        <div className="wrap footer-row">
          <span>Simulated payments. No real card is ever charged.</span>
          <span>
            API docs: <a href="/api/tickets/swagger/">Tickets</a> · <a href="/api/payments/docs/">Payments</a>{' '}
            · <a href="/api/ledger/docs">Ledger</a>
          </span>
        </div>
      </footer>
    </div>
  );
}
