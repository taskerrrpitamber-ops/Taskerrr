import { createHash } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { LngLat } from '@taskerrr/validation';
import { LIMITS } from '../../config/limits.ts';

// Maps behind an interface (AI rule R-15). The real provider (Q29: Google Maps by default) adds the
// outgoing-call rules from loop rules B4: 5 s timeout, 3 tries, circuit breaker.
export interface RouteEstimate {
  distanceMeters: number;
  durationSeconds: number;
}

export interface MapsProvider {
  route(from: LngLat, to: LngLat): Promise<RouteEstimate>;
}

const EARTH_RADIUS_M = 6_371_000;
const toRad = (deg: number) => (deg * Math.PI) / 180;

export function straightLineMeters(a: LngLat, b: LngLat): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

/**
 * Development and tests only (env refuses it in production). Road distance ≈ straight line × 1.35,
 * at an average city speed of 18 km/h. Good enough to exercise pricing; not for real fares.
 */
export class FakeMapsProvider implements MapsProvider {
  async route(from: LngLat, to: LngLat): Promise<RouteEstimate> {
    const distanceMeters = Math.round(straightLineMeters(from, to) * 1.35);
    const durationSeconds = Math.max(60, Math.round(distanceMeters / (18_000 / 3600)));
    return { distanceMeters, durationSeconds };
  }
}

/** Caches routes briefly (plan Phase 3) so repeated quotes don't pay for the same lookup twice. */
export class CachedMapsProvider implements MapsProvider {
  constructor(
    private readonly inner: MapsProvider,
    private readonly redis: Redis,
  ) {}

  async route(from: LngLat, to: LngLat): Promise<RouteEstimate> {
    // ~11 m precision; coordinates are hashed so the key never stores a location.
    const key = `maps:route:${createHash('sha256')
      .update([from.lng, from.lat, to.lng, to.lat].map((n) => n.toFixed(4)).join(','))
      .digest('hex')
      .slice(0, 32)}`;
    const cached = await this.redis.get(key).catch(() => null);
    if (cached) return JSON.parse(cached) as RouteEstimate;
    const estimate = await this.inner.route(from, to);
    await this.redis
      .set(key, JSON.stringify(estimate), 'EX', LIMITS.maps.routeCacheTtlSec)
      .catch(() => undefined);
    return estimate;
  }
}
