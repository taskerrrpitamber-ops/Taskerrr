'use client';

import { useState, type ReactNode } from 'react';
import { errorMessage, useAdminSession } from '@/lib/session';

function LoginForm() {
  const { requestOtp, verifyOtp } = useAdminSession();
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (!sent) {
        await requestOtp(phone);
        setSent(true);
      } else await verifyOtp(phone, code);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="mx-auto mt-24 flex w-full max-w-sm flex-col gap-3">
      <h1 className="pl-[0.3em] text-center text-2xl tracking-[0.3em] text-navy">TASKERRR</h1>
      <div className="mx-auto h-0.5 w-14 bg-gold" />
      <p className="text-center text-sm text-muted italic">Operations dashboard</p>
      <label className="text-sm font-medium" htmlFor="phone">
        Mobile number
      </label>
      <input
        id="phone"
        className="rounded-lg border bg-surface px-3 py-2"
        value={phone}
        onChange={(e) => setPhone(e.target.value)}
        disabled={sent}
        autoComplete="tel"
      />
      {sent ? (
        <>
          <label className="text-sm font-medium" htmlFor="code">
            6-digit code
          </label>
          <input
            id="code"
            className="rounded-lg border bg-surface px-3 py-2"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            inputMode="numeric"
            maxLength={6}
            autoComplete="one-time-code"
          />
        </>
      ) : null}
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      <button
        type="submit"
        disabled={busy}
        className="rounded bg-navy px-4 py-2 font-medium text-champagne disabled:opacity-60"
      >
        {busy ? 'Please wait…' : sent ? 'Log in' : 'Send code'}
      </button>
    </form>
  );
}

/** Every admin page sits behind this: logged in AND holding the ADMIN role (the API checks again). */
export function AdminGate({ children }: { children: ReactNode }) {
  const { status, isAdmin, user, logout } = useAdminSession();
  if (status === 'loading') return <p className="p-8 text-muted">Loading…</p>;
  if (status === 'signedOut') return <LoginForm />;
  if (!isAdmin) {
    return (
      <div className="mx-auto mt-24 max-w-sm space-y-3">
        <p>
          This account ({user?.phone.slice(-4) ? `••••${user.phone.slice(-4)}` : 'unknown'}) is not
          an admin.
        </p>
        <button className="text-gold-text underline" onClick={() => void logout()}>
          Log out
        </button>
      </div>
    );
  }
  return (
    <div className="min-h-full">
      <header className="flex items-center justify-between border-b bg-navy px-6 py-3 text-champagne">
        <a href="/verification" className="font-display tracking-[0.3em]">
          TASKERRR <span className="text-sm tracking-normal text-gold">· Admin</span>
        </a>
        <button className="text-sm text-champagne underline" onClick={() => void logout()}>
          Log out
        </button>
      </header>
      <main className="mx-auto max-w-5xl p-6">{children}</main>
    </div>
  );
}
