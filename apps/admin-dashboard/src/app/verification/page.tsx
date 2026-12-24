'use client';

import { useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { AdminGate } from '@/components/admin-gate';
import { errorMessage, useAdminSession } from '@/lib/session';

const STATUSES = ['PENDING', 'REJECTED', 'APPROVED'] as const;

function Queue() {
  const { authed } = useAdminSession();
  const [status, setStatus] = useState<(typeof STATUSES)[number]>('PENDING');
  const queue = useInfiniteQuery({
    queryKey: ['verification-queue', status],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      authed((api) =>
        api.verificationQueue({ status, limit: 50, ...(pageParam ? { cursor: pageParam } : {}) }),
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const rows = queue.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <>
      <h1 className="mb-4 text-2xl font-semibold">Driver verification</h1>
      <div className="mb-4 flex gap-2">
        {STATUSES.map((s) => (
          <button
            key={s}
            onClick={() => setStatus(s)}
            className={`rounded-full border px-3 py-1 text-sm ${s === status ? 'bg-teal-700 text-white' : ''}`}
          >
            {s.charAt(0) + s.slice(1).toLowerCase()}
          </button>
        ))}
      </div>
      {queue.error ? <p className="text-red-700">{errorMessage(queue.error)}</p> : null}
      <table className="w-full text-left text-sm">
        <thead className="border-b text-zinc-500">
          <tr>
            <th className="py-2">Driver</th>
            <th>Phone</th>
            <th>Docs to review</th>
            <th>Vehicles to review</th>
            <th>Applied</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.driverId} className="border-b hover:bg-zinc-50">
              <td className="py-2">
                <a className="text-teal-700 underline" href={`/verification/${r.driverId}`}>
                  {r.fullName ?? 'No name yet'}
                </a>
              </td>
              <td>{r.phoneLast4 ? `••••${r.phoneLast4}` : '—'}</td>
              <td>{r.pendingDocuments}</td>
              <td>{r.pendingVehicles}</td>
              <td>{new Date(r.createdAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {queue.isPending ? <p className="mt-4 text-zinc-500">Loading…</p> : null}
      {queue.isSuccess && rows.length === 0 ? (
        <p className="mt-4 text-zinc-500">Nothing here.</p>
      ) : null}
      {queue.hasNextPage ? (
        <button
          className="mt-4 underline"
          disabled={queue.isFetchingNextPage}
          onClick={() => void queue.fetchNextPage()}
        >
          Load more
        </button>
      ) : null}
    </>
  );
}

export default function VerificationPage() {
  return (
    <AdminGate>
      <Queue />
    </AdminGate>
  );
}
