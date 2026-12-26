import { LIMITS } from '../config/limits.ts';
import { AppError } from './errors.ts';
import { sleep, withJitter } from './sleep.ts';

/** Thrown by a provider call for failures worth retrying (network, timeout, 5xx). Anything else is not retried. */
export class RetryableProviderError extends Error {}

export interface ProviderLimits {
  attempts: number;
  backoffMs: readonly number[];
  timeoutMs: number;
  breakerFailures: number;
  breakerCooldownMs: number;
}

/**
 * Loop rules B4 for outgoing calls: each try has a 5 s timeout, at most 3 tries with backoff + jitter, and a
 * circuit breaker per provider: after 5 failures in a row, calls fail fast for 30 s.
 */
export class ProviderCaller {
  private consecutiveFailures = 0;
  private openUntil = 0;

  constructor(
    readonly name: string,
    private readonly limits: ProviderLimits = LIMITS.providerCalls,
    private readonly wait: (ms: number) => Promise<void> = sleep,
  ) {}

  async call<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (Date.now() < this.openUntil) {
      throw new AppError(
        'SERVICE_UNAVAILABLE',
        `${this.name} is unavailable right now, please try again shortly`,
      );
    }
    for (let attempt = 1; ; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.limits.timeoutMs);
      try {
        const result = await work(controller.signal);
        this.consecutiveFailures = 0;
        return result;
      } catch (error) {
        const retryable = error instanceof RetryableProviderError || controller.signal.aborted;
        this.consecutiveFailures++;
        if (this.consecutiveFailures >= this.limits.breakerFailures) {
          this.openUntil = Date.now() + this.limits.breakerCooldownMs;
          this.consecutiveFailures = 0;
        }
        if (!retryable || attempt >= this.limits.attempts || Date.now() < this.openUntil) {
          if (retryable)
            throw new AppError(
              'SERVICE_UNAVAILABLE',
              `${this.name} did not answer, please try again`,
            );
          throw error;
        }
        await this.wait(withJitter(this.limits.backoffMs[attempt - 1] ?? 3000));
      } finally {
        clearTimeout(timer);
      }
    }
  }
}
