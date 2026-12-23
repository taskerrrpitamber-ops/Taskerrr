'use client';

import { createApiClient } from '@taskerrr/api-client';
import { useEffect, useState } from 'react';

const api = createApiClient({
  baseUrl: process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000',
});

export function ApiStatus() {
  const [status, setStatus] = useState('Checking API…');

  // Runs once on mount (empty deps), so it cannot loop (loop rules B7).
  useEffect(() => {
    let active = true;
    api
      .health()
      .then(() => active && setStatus('API OK'))
      .catch((error: unknown) => active && setStatus(`API unreachable: ${String(error)}`));
    return () => {
      active = false;
    };
  }, []);

  return <p data-testid="api-status">{status}</p>;
}
