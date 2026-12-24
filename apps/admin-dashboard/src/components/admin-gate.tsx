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
      <h1 className="text-2xl font-semibold">Taskerrr Admin</h1>
      <label className="text-sm font-medium" htmlFor="phone">
        Mobile number
      </label>
      <input
        id="phone"
        className="rounded border px-3 py-2"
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
            className="rounded border px-3 py-2"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            inputMode="numeric"
            maxLength={6}
            autoComplete="one-time-code"
          />
        </>
      ) : null}
      {error ? <p className="text-sm text-red-700">{error}</p> : null}
      <button
        type="submit"
        disabled={busy}
        className="rounded bg-teal-700 px-4 py-2 font-medium text-white disabled:opacity-60"
      >
        {busy ? 'Please wait…' : sent ? 'Log in' : 'Send code'}
      </button>
    </form>
  );
}

/** Every admin page sits behind this: logged in AND holding the ADMIN role (the API checks again). */
export function AdminGate({ children }: { children: ReactNode }) {
  const { status, isAdmin, user, logout } = useAdminSession();
  if (status === 'loading') return <p className="p-8 text-zinc-500">Loading…</p>;
  if (status === 'signedOut') return <LoginForm />;
  if (!isAdmin) {
    return (
      <div className="mx-auto mt-24 max-w-sm space-y-3">
        <p>
          This account ({user?.phone.slice(-4) ? `••••${user.phone.slice(-4)}` : 'unknown'}) is not
          an admin.
        </p>
        <button className="text-teal-700 underline" onClick={() => void logout()}>
          Log out
        </button>
      </div>
    );
  }
  return (
    <div className="min-h-full">
      <header className="flex items-center justify-between border-b px-6 py-3">
        <a href="/verification" className="font-semibold">
          Taskerrr Admin
        </a>
        <button className="text-sm text-teal-700 underline" onClick={() => void logout()}>
          Log out
        </button>
      </header>
      <main className="mx-auto max-w-5xl p-6">{children}</main>
    </div>
  );
}
