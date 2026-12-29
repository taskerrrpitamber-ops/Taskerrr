import { AppError } from './errors.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Keyset position for "newest first" lists: a time in microseconds plus the row id to break ties. */
export interface KeysetPosition {
  micros: string;
  id: string;
}

/** The cursor is opaque to clients: base64url of "<microseconds>|<row id>". */
export function encodeCursor(p: KeysetPosition): string {
  return Buffer.from(`${p.micros}|${p.id}`).toString('base64url');
}

export function decodeCursor(cursor: string | undefined): KeysetPosition | null {
  if (cursor === undefined) return null;
  const [micros, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  if (!micros || !/^\d{1,19}$/.test(micros) || !id || !UUID.test(id))
    throw new AppError('VALIDATION_FAILED', 'Invalid cursor');
  return { micros, id };
}
