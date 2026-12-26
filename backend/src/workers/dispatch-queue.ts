import type { Job, Queue } from 'bullmq';
import type { DispatchScheduler, Dispatcher } from '../modules/dispatch/dispatcher.ts';

export const DISPATCH_QUEUE = 'dispatch';

// BullMQ custom ids may not contain ':' (BullMQ 6), so ids use '-'. Same id = same job: duplicates are dropped,
// and the processors re-check ride state anyway, so a late or repeated job is harmless (loop rules B3, B5).
const roundJobId = (rideId: string, cycle: number, round: number) =>
  `round-${rideId}-${cycle}-${round}`;
const timeoutJobId = (rideId: string, cycle: number, round: number) =>
  `timeout-${rideId}-${cycle}-${round}`;

export function createBullScheduler(queue: Queue): DispatchScheduler {
  return {
    async startRound(rideId, round, cycle) {
      await queue.add(
        'dispatch-round',
        { rideId, round, cycle },
        { jobId: roundJobId(rideId, cycle, round) },
      );
    },
    async scheduleRoundTimeout(rideId, round, cycle, delayMs) {
      await queue.add(
        'round-timeout',
        { rideId, round, cycle },
        { jobId: timeoutJobId(rideId, cycle, round), delay: delayMs },
      );
    },
    async fireRoundTimeoutNow(rideId, round, cycle) {
      const job = await queue.getJob(timeoutJobId(rideId, cycle, round));
      if (job && (await job.isDelayed())) await job.promote();
    },
  };
}

export function dispatchProcessor(dispatcher: Dispatcher) {
  return async (job: Job<{ rideId: string; round: number; cycle?: number }>) => {
    const { rideId, round, cycle = 0 } = job.data;
    if (job.name === 'dispatch-round') return dispatcher.dispatchRound(rideId, round, cycle);
    if (job.name === 'round-timeout') return dispatcher.roundTimeout(rideId, round, cycle);
    throw new Error(`Unknown dispatch job ${job.name}`);
  };
}
