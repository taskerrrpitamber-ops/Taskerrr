// Push behind an interface (AI rule R-15). The real provider (FCM or Expo's push service) waits on Q80.

export interface PushMessage {
  title: string;
  body: string;
  /** Small string map the app uses to open the right screen. Never personal data. */
  data: Record<string, string>;
}

export interface PushResult {
  /** Tokens the provider says are gone; the caller forgets them. */
  invalidTokens: string[];
}

export interface PushProvider {
  send(tokens: string[], message: PushMessage): Promise<PushResult>;
}

/** Development: prints the title only, never the token (AI rule R-43). Refused in production by env. */
export class ConsolePushProvider implements PushProvider {
  async send(tokens: string[], message: PushMessage): Promise<PushResult> {
    process.stdout.write(`[DEV ONLY] Push to ${tokens.length} device(s): ${message.title}\n`);
    return { invalidTokens: [] };
  }
}

/** Tests only: records what would be sent; tokens put in `unregistered` come back as invalid. */
export class MemoryPushProvider implements PushProvider {
  readonly sent: { tokens: string[]; message: PushMessage }[] = [];
  readonly unregistered = new Set<string>();
  async send(tokens: string[], message: PushMessage): Promise<PushResult> {
    this.sent.push({ tokens, message });
    return { invalidTokens: tokens.filter((t) => this.unregistered.has(t)) };
  }
}

export function createPushProvider(kind: 'console' | 'memory'): PushProvider {
  return kind === 'console' ? new ConsolePushProvider() : new MemoryPushProvider();
}
