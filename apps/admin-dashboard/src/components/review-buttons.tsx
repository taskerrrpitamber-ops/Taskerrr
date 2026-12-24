'use client';

import { useState } from 'react';

/** Approve, or reject with a reason the driver can act on (the API refuses a rejection without one). */
export function ReviewButtons({
  onReview,
  busy,
}: {
  onReview: (decision: 'APPROVE' | 'REJECT', reason?: string) => void;
  busy: boolean;
}) {
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  if (rejecting) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <input
          className="min-w-64 rounded border px-2 py-1 text-sm"
          placeholder="Reason shown to the driver"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        <button
          disabled={busy || reason.trim().length < 3}
          onClick={() => onReview('REJECT', reason.trim())}
          className="rounded bg-red-700 px-3 py-1 text-sm text-white disabled:opacity-50"
        >
          Reject
        </button>
        <button onClick={() => setRejecting(false)} className="text-sm underline">
          Cancel
        </button>
      </div>
    );
  }
  return (
    <div className="flex gap-2">
      <button
        disabled={busy}
        onClick={() => onReview('APPROVE')}
        className="rounded bg-teal-700 px-3 py-1 text-sm text-white disabled:opacity-50"
      >
        Approve
      </button>
      <button
        disabled={busy}
        onClick={() => setRejecting(true)}
        className="rounded border border-red-700 px-3 py-1 text-sm text-red-700 disabled:opacity-50"
      >
        Reject…
      </button>
    </div>
  );
}
