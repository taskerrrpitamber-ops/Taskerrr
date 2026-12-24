'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { AdminSessionProvider } from '@/lib/session';

export function Providers({ children }: { children: ReactNode }) {
  // Bounded retries for reads (loop rules B4); mutations are never retried automatically.
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: 2 }, mutations: { retry: 0 } } }),
  );
  return (
    <QueryClientProvider client={client}>
      <AdminSessionProvider>{children}</AdminSessionProvider>
    </QueryClientProvider>
  );
}
