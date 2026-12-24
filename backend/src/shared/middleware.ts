import { randomUUID } from 'node:crypto';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import type { Logger } from 'pino';
import { AppError } from './errors.ts';

const REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/;

/** Reuse a well-formed incoming X-Request-Id, otherwise create one. */
export function requestId(incoming: string | string[] | undefined): string {
  return typeof incoming === 'string' && REQUEST_ID.test(incoming) ? incoming : randomUUID();
}

export const notFound: RequestHandler = (_req, _res, next) => {
  next(new AppError('NOT_FOUND', 'Route not found'));
};

function isJsonSyntaxError(error: unknown): boolean {
  return error instanceof SyntaxError && 'type' in error && error.type === 'entity.parse.failed';
}

export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (error, req, res, _next) => {
    let appError: AppError;
    if (error instanceof AppError) {
      appError = error;
    } else if (error instanceof ZodError) {
      appError = new AppError('VALIDATION_FAILED', 'Invalid request', { issues: error.issues });
    } else if (isJsonSyntaxError(error)) {
      appError = new AppError('VALIDATION_FAILED', 'Request body is not valid JSON');
    } else {
      logger.error({ err: error, requestId: req.id }, 'unhandled error');
      appError = new AppError('INTERNAL', 'Something went wrong');
    }
    const retryAfter = appError.details?.retryAfterSeconds;
    if (typeof retryAfter === 'number') res.setHeader('Retry-After', String(retryAfter));
    res.status(appError.status).json(appError.toBody());
  };
}
