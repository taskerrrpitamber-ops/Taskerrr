import type { Redis } from 'ioredis';
import type { SocketPayloads } from '@taskerrr/shared-types';

// Both the API and the worker publish here; every API process relays to its own sockets (socket.ts).
// Redis pub/sub is fire-and-forget, which loop rules C tolerates: clients re-fetch state over REST (R-53).
export const REALTIME_CHANNEL = 'taskerrr:realtime';

export interface RealtimeMessage {
  room: string;
  event: keyof SocketPayloads;
  payload: unknown;
}

export interface RealtimePublisher {
  publish<E extends keyof SocketPayloads>(
    room: string,
    event: E,
    payload: SocketPayloads[E],
  ): Promise<void>;
}

export function createRealtimePublisher(redis: Redis): RealtimePublisher {
  return {
    async publish(room, event, payload) {
      await redis
        .publish(
          REALTIME_CHANNEL,
          JSON.stringify({ room, event, payload } satisfies RealtimeMessage),
        )
        .catch(() => undefined);
    },
  };
}
