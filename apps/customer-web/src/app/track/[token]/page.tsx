'use client';

import { ApiError, createApiClient } from '@taskerrr/api-client';
import type { SharedTrip } from '@taskerrr/shared-types';
import { useParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';

const api = createApiClient({
  baseUrl: process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000',
});

const LABELS: Record<string, string> = {
  SEARCHING: 'Finding a driver',
  ACCEPTED: 'Driver on the way to pickup',
  DRIVER_ARRIVING: 'Driver on the way to pickup',
  DRIVER_ARRIVED: 'Driver has arrived at pickup',
  OTP_VERIFIED: 'Trip started',
  IN_PROGRESS: 'Trip in progress',
};

/** Polls at most every 5 s, only while the tab is visible, and stops when the trip ends (loop rules B7). */
function Tracker({ token }: { token: string }) {
  const [trip, setTrip] = useState<SharedTrip | null>(null);
  const [ended, setEnded] = useState(false);

  useEffect(() => {
    if (ended) return;
    let active = true;
    const load = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const next = await api.sharedTrip(token);
        if (active) setTrip(next);
      } catch (e) {
        if (active && e instanceof ApiError && e.status === 404) setEnded(true);
      }
    };
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [token, ended]);

  if (ended)
    return <p className="text-muted">This trip has ended or the link is no longer valid.</p>;
  if (!trip) return <p className="text-muted">Loading…</p>;
  return (
    <div className="space-y-2">
      <p className="text-xl font-semibold">{LABELS[trip.status] ?? trip.status}</p>
      {trip.vehicle ? (
        <p>
          {trip.driverFirstName ?? 'Driver'} · {trip.vehicle.color} {trip.vehicle.model} ·{' '}
          <span className="font-mono font-semibold">{trip.vehicle.registrationNumber}</span>
        </p>
      ) : null}
      {trip.dropAddress ? <p className="text-muted">Going to: {trip.dropAddress}</p> : null}
      {trip.driverLocation ? (
        <a
          className="text-gold-text underline"
          target="_blank"
          rel="noreferrer"
          href={`https://www.openstreetmap.org/?mlat=${trip.driverLocation.lat}&mlon=${trip.driverLocation.lng}#map=16/${trip.driverLocation.lat}/${trip.driverLocation.lng}`}
        >
          See the driver&apos;s current location on a map
        </a>
      ) : null}
      <p className="text-xs text-muted">
        Updated {new Date(trip.updatedAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' })}
      </p>
    </div>
  );
}

function TrackerFromUrl() {
  const { token } = useParams<{ token: string }>();
  return <Tracker token={token} />;
}

export default function TrackPage() {
  return (
    <main className="mx-auto w-full max-w-md space-y-4 p-6">
      <h1 className="text-2xl tracking-[0.2em] text-navy">TASKERRR</h1>
      <div className="h-0.5 w-12 bg-gold" />
      <p className="text-sm text-muted">A trip shared with you</p>
      {/* Cache Components: URL data must be read inside a Suspense boundary. */}
      <Suspense fallback={<p className="text-muted">Loading…</p>}>
        <TrackerFromUrl />
      </Suspense>
    </main>
  );
}
