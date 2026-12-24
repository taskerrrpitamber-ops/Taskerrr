import { z } from 'zod';
import { AppError } from './errors.ts';

const uuid = z.string().uuid();

/** Malformed ids answer 404, like ids that belong to someone else (AI rule R-41). */
export function idParam(value: unknown): string {
  const parsed = uuid.safeParse(value);
  if (!parsed.success) throw new AppError('NOT_FOUND', 'Not found');
  return parsed.data;
}
