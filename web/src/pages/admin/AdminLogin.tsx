import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { api } from '@/api/client';
import { Brand } from '@/components/Brand';
import { ErrorState } from '@/components/ui';

export function AdminLogin() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const login = useMutation({
    mutationFn: () => api.login(email, password),
    onSuccess: (me) => {
      queryClient.setQueryData(['me'], me);
      void navigate('/admin');
    },
  });

  return (
    <div className="paper paper-center">
      <form
        className="login-card"
        onSubmit={(e) => {
          e.preventDefault();
          login.mutate();
        }}
      >
        <Brand to="/" label="e‑ticketing" />
        <div>
          <p className="mono-label mono-gold">BACKOFFICE</p>
          <h1 className="title">Sign in</h1>
          <p className="muted">Transactions, the ledger and ticket stock.</p>
        </div>
        <label className="field">
          <span>Email</span>
          <input
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>
        <label className="field">
          <span>Password</span>
          <input
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {login.isError ? <ErrorState error={login.error} /> : null}
        <button type="submit" className="btn btn-ink btn-block btn-lg" disabled={login.isPending}>
          {login.isPending ? 'Signing in…' : 'Sign in'}
        </button>
        <p className="muted small">Five wrong passwords lock the account for 15 minutes.</p>
      </form>
    </div>
  );
}
