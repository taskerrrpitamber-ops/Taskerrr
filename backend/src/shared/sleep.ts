export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** ±50% jitter, so retries from many clients don't line up (loop rules B4). */
export const withJitter = (ms: number) => Math.round(ms * (0.5 + Math.random()));
