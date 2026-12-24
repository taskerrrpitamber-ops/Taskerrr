'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DocumentType, DriverDocument } from '@taskerrr/shared-types';
import { useParams } from 'next/navigation';
import { Suspense } from 'react';
import { AdminGate } from '@/components/admin-gate';
import { ReviewButtons } from '@/components/review-buttons';
import { errorMessage, useAdminSession } from '@/lib/session';

const LABELS: Record<DocumentType, string> = {
  DRIVING_LICENCE: 'Driving licence',
  PROFILE_PHOTO: 'Profile photo',
  VEHICLE_RC: 'Vehicle RC',
  VEHICLE_INSURANCE: 'Insurance',
  POLICE_VERIFICATION: 'Police verification',
};

function Status({ value }: { value: string }) {
  const color =
    value === 'APPROVED'
      ? 'text-teal-700'
      : value === 'PENDING'
        ? 'text-amber-700'
        : 'text-red-700';
  return <span className={`text-sm font-medium ${color}`}>{value}</span>;
}

function Detail({ driverId }: { driverId: string }) {
  const { authed } = useAdminSession();
  const queryClient = useQueryClient();
  const key = ['verification-driver', driverId];
  const driver = useQuery({
    queryKey: key,
    queryFn: () => authed((api) => api.verificationDriver(driverId)),
  });

  const review = useMutation({
    mutationFn: (v: {
      target: 'drivers' | 'vehicles' | 'documents';
      id: string;
      decision: 'APPROVE' | 'REJECT';
      reason?: string;
    }) => authed((api) => api.review(v.target, v.id, v.decision, v.reason)),
    onSuccess: (updated) => {
      queryClient.setQueryData(key, updated);
      void queryClient.invalidateQueries({ queryKey: ['verification-queue'] });
    },
  });

  // The link is created on click and expires in 5 minutes; every view is audited by the API.
  async function view(doc: DriverDocument) {
    const tab = window.open('', '_blank', 'noopener');
    try {
      const { url } = await authed((api) => api.adminDocumentViewUrl(doc.id));
      if (tab) tab.location.href = url;
      else window.location.assign(url);
    } catch (e) {
      tab?.close();
      alert(errorMessage(e));
    }
  }

  if (driver.isPending) return <p className="text-zinc-500">Loading…</p>;
  if (driver.error) return <p className="text-red-700">{errorMessage(driver.error)}</p>;
  const d = driver.data;

  const docRow = (doc: DriverDocument) => (
    <li key={doc.id} className="flex flex-wrap items-center justify-between gap-2 border-b py-2">
      <div>
        <p className="font-medium">{LABELS[doc.documentType]}</p>
        <p className="text-sm text-zinc-500">
          <Status value={doc.verificationStatus} />
          {doc.expiryDate ? ` · expires ${doc.expiryDate}` : ''}
          {doc.rejectionReason ? ` · ${doc.rejectionReason}` : ''}
        </p>
      </div>
      <div className="flex items-center gap-3">
        <button className="text-sm underline" onClick={() => void view(doc)}>
          View
        </button>
        {doc.verificationStatus === 'PENDING' ? (
          <ReviewButtons
            busy={review.isPending}
            onReview={(decision, reason) =>
              review.mutate({
                target: 'documents',
                id: doc.id,
                decision,
                ...(reason ? { reason } : {}),
              })
            }
          />
        ) : null}
      </div>
    </li>
  );

  return (
    <div className="space-y-6">
      <a href="/verification" className="text-sm underline">
        ← Back to queue
      </a>
      <section className="space-y-1">
        <h1 className="text-2xl font-semibold">{d.fullName ?? 'No name yet'}</h1>
        <p className="text-sm">
          Licence {d.licenceNumber} · <Status value={d.verificationStatus} />
          {d.isBlocked ? ' · BLOCKED' : ''}
        </p>
        {d.rejectionReason ? (
          <p className="text-sm text-red-700">Rejected: {d.rejectionReason}</p>
        ) : null}
        {d.verificationStatus === 'PENDING' ? (
          <div className="pt-2">
            <ReviewButtons
              busy={review.isPending}
              onReview={(decision, reason) =>
                review.mutate({
                  target: 'drivers',
                  id: d.id,
                  decision,
                  ...(reason ? { reason } : {}),
                })
              }
            />
          </div>
        ) : null}
        {review.error ? <p className="text-sm text-red-700">{errorMessage(review.error)}</p> : null}
      </section>

      <section>
        <h2 className="mb-2 text-lg font-semibold">Driver documents</h2>
        <ul>{d.documents.filter((doc) => !doc.vehicleId).map(docRow)}</ul>
        {d.documents.filter((doc) => !doc.vehicleId).length === 0 ? (
          <p className="text-sm text-zinc-500">None uploaded yet.</p>
        ) : null}
      </section>

      <section className="space-y-4">
        <h2 className="text-lg font-semibold">Vehicles</h2>
        {d.vehicles.length === 0 ? (
          <p className="text-sm text-zinc-500">No vehicle added yet.</p>
        ) : null}
        {d.vehicles.map((v) => (
          <div key={v.id} className="rounded border p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-medium">
                {v.vehicleType.name} · {v.registrationNumber} · {v.brand} {v.model}, {v.color} (
                {v.manufacturingYear}) · <Status value={v.verificationStatus} />
              </p>
              {v.verificationStatus === 'PENDING' ? (
                <ReviewButtons
                  busy={review.isPending}
                  onReview={(decision, reason) =>
                    review.mutate({
                      target: 'vehicles',
                      id: v.id,
                      decision,
                      ...(reason ? { reason } : {}),
                    })
                  }
                />
              ) : null}
            </div>
            <ul>{d.documents.filter((doc) => doc.vehicleId === v.id).map(docRow)}</ul>
          </div>
        ))}
      </section>

      <section>
        <h2 className="mb-2 text-lg font-semibold">Still blocking go-online</h2>
        {d.onlineBlockers.length === 0 ? (
          <p className="text-sm text-teal-700">
            Nothing. This driver can go online once Phase 4 ships.
          </p>
        ) : (
          <ul className="list-disc pl-5 text-sm">
            {d.onlineBlockers.map((b, i) => (
              <li key={i}>
                {b.code}
                {'documentType' in b ? ` · ${LABELS[b.documentType]}` : ''}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function DetailFromUrl() {
  const { driverId } = useParams<{ driverId: string }>();
  return <Detail driverId={driverId} />;
}

export default function DriverVerificationPage() {
  // Cache Components: URL data must be read inside a Suspense boundary.
  return (
    <AdminGate>
      <Suspense fallback={<p className="text-zinc-500">Loading…</p>}>
        <DetailFromUrl />
      </Suspense>
    </AdminGate>
  );
}
