// SMS behind an interface (AI rule R-15). Real provider (MSG91, Q30) arrives before the pilot.
export interface SmsProvider {
  sendLoginOtp(phoneE164: string, code: string): Promise<void>;
  /** SOS text to an emergency contact (Q23). */
  sendSosAlert(phoneE164: string, message: string): Promise<void>;
}

/** Development only (env refuses it elsewhere). Prints to stdout, never to the structured log (R-43). */
export class ConsoleSmsProvider implements SmsProvider {
  async sendLoginOtp(phoneE164: string, code: string): Promise<void> {
    process.stdout.write(`\n[DEV ONLY] Login OTP for ••••${phoneE164.slice(-4)}: ${code}\n\n`);
  }

  async sendSosAlert(phoneE164: string, message: string): Promise<void> {
    process.stdout.write(`\n[DEV ONLY] SOS text to ••••${phoneE164.slice(-4)}: ${message}\n\n`);
  }
}

/** Tests only: keeps the last code per phone in memory. */
export class MemorySmsProvider implements SmsProvider {
  readonly sent = new Map<string, string>();
  readonly sosTexts: { phone: string; message: string }[] = [];
  async sendLoginOtp(phoneE164: string, code: string): Promise<void> {
    this.sent.set(phoneE164, code);
  }
  async sendSosAlert(phone: string, message: string): Promise<void> {
    this.sosTexts.push({ phone, message });
  }
}

export function createSmsProvider(kind: 'console' | 'memory'): SmsProvider {
  return kind === 'console' ? new ConsoleSmsProvider() : new MemorySmsProvider();
}
