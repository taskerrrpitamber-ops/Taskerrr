import type { Job, Queue } from 'bullmq';
import type { DispatchScheduler, Dispatcher } from '../modules/dispatch/dispatcher.ts';

export const DISPATCH_QUEUE = 'dispatch';

// BullMQ custom ids may not contain ':' (BullMQ 6), so ids use '-'. Same id = same job: duplicates are dropped,
// and the processors re-check ride state anyway, so a late or repeated job is harmless (loop rules B3, B5).
const roundJobId = (rideId: string, round: number) => `round-${rideId}-${round}`;
const timeoutJobId = (rideId: string, round: number) => `timeout-${rideId}-${round}`;

export function createBullScheduler(queue: Queue): DispatchScheduler {
  return {
    async startRound(rideId, round) {
      await queue.add('dispatch-round', { rideId, round }, { jobId: roundJobId(rideId, round) });
    },
    async scheduleRoundTimeout(rideId, round, delayMs) {
      await queue.add(
        'round-timeout',
        { rideId, round },
        { jobId: timeoutJobId(rideId, round), delay: delayMs },
      );
    },
    async fireRoundTimeoutNow(rideId, round) {
      const job = await queue.getJob(timeoutJobId(rideId, round));
      if (job && (await job.isDelayed())) await job.promote();
    },
  };
}

export function dispatchProcessor(dispatcher: Dispatcher) {
  return async (job: Job<{ rideId: string; round: number }>) => {
    const { rideId, round } = job.data;
    if (job.name === 'dispatch-round') return dispatcher.dispatchRound(rideId, round);
    if (job.name === 'round-timeout') return dispatcher.roundTimeout(rideId, round);
    throw new Error(`Unknown dispatch job ${job.name}`);
  };
}
