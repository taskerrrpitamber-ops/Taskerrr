import { describe, expect, it } from 'vitest';
import {
  CUSTOMER_ACTIVE_RIDE_STATUSES,
  RIDE_STATUSES,
  RIDE_TRANSITIONS,
  TERMINAL_RIDE_STATUSES,
  type RideStatus,
} from './ride-status.ts';

const terminal = new Set<RideStatus>(TERMINAL_RIDE_STATUSES);

describe('ride transition table (loop rules B2)', () => {
  it('has no edge leaving a terminal state', () => {
    expect(RIDE_TRANSITIONS.filter((t) => terminal.has(t.from))).toEqual([]);
  });

  it('only allows SEARCHING again after a driver cancels (the one bounded backward edge)', () => {
    const intoSearching = RIDE_TRANSITIONS.filter((t) => t.to === 'SEARCHING').map((t) => t.from);
    expect(new Set(intoSearching)).toEqual(
      new Set(['SCHEDULED', 'REQUESTED', 'ACCEPTED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED']),
    );
    for (const t of RIDE_TRANSITIONS.filter(
      (t) => t.to === 'SEARCHING' && !['SCHEDULED', 'REQUESTED'].includes(t.from),
    )) {
      expect(t.actors).toEqual(['SYSTEM']);
      expect(t.guard).toMatch(/reassignment_count < 2/);
    }
  });

  it('can reach a terminal state from every non-terminal state (no traps)', () => {
    for (const start of RIDE_STATUSES.filter((s) => !terminal.has(s))) {
      const seen = new Set<RideStatus>([start]);
      const queue: RideStatus[] = [start];
      while (queue.length > 0) {
        const current = queue.shift() as RideStatus;
        for (const t of RIDE_TRANSITIONS.filter((t) => t.from === current)) {
          if (!seen.has(t.to)) {
            seen.add(t.to);
            queue.push(t.to);
          }
        }
      }
      expect(
        [...seen].some((s) => terminal.has(s)),
        `${start} cannot finish`,
      ).toBe(true);
    }
  });

  it('forbids sample illegal moves', () => {
    const has = (from: RideStatus, to: RideStatus) =>
      RIDE_TRANSITIONS.some((t) => t.from === from && t.to === to);
    expect(has('COMPLETED', 'IN_PROGRESS')).toBe(false);
    expect(has('SEARCHING', 'COMPLETED')).toBe(false);
    expect(has('IN_PROGRESS', 'SEARCHING')).toBe(false);
    expect(has('REQUESTED', 'ACCEPTED')).toBe(false);
  });

  it('lets only admins cancel a trip in progress', () => {
    const edges = RIDE_TRANSITIONS.filter((t) => t.from === 'IN_PROGRESS' && t.to === 'CANCELLED');
    expect(edges.flatMap((t) => t.actors)).toEqual(['ADMIN']);
  });

  it('does not count SCHEDULED as an active customer ride', () => {
    expect(CUSTOMER_ACTIVE_RIDE_STATUSES).not.toContain('SCHEDULED');
  });
});
