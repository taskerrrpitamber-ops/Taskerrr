'use client';

import { AdminGate } from '@/components/admin-gate';

export default function Home() {
  return (
    <AdminGate>
      <h1 className="mb-4 text-2xl font-semibold">Welcome</h1>
      <a className="text-gold-text underline" href="/verification">
        Driver verification queue →
      </a>
    </AdminGate>
  );
}
