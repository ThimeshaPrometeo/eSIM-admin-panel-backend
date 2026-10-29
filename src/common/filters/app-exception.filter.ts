// One error shape for every response: { "error": { "code", "message", "details"? } }. No stack traces.
import { Catch, HttpException, Logger, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { currentContext } from '../context/request-context';
import { AppError } from '../utils/errors';

const HTTP_CODES: Record<number, string> = {
  400: 'BAD_REQUEST', 401: 'UNAUTHENTICATED', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 405: 'METHOD_NOT_ALLOWED',
  409: 'CONFLICT', 413: 'PAYLOAD_TOO_LARGE', 422: 'UNPROCESSABLE', 429: 'RATE_LIMITED',
};

@Catch()
export class AppExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('AppExceptionFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const { status, body } = this.shape(exception);
    if (status >= 500) {
      const requestId = currentContext()?.requestId;
      this.logger.error(`${requestId ?? '-'} ${(exception as Error)?.stack ?? String(exception)}`);
    }
    if (!res.headersSent) res.status(status).json({ error: body });
  }

  private shape(e: unknown): { status: number; body: { code: string; message: string; details?: unknown } } {
    if (e instanceof AppError) {
      return { status: e.httpStatus, body: { code: e.code, message: e.message, ...(e.details !== undefined ? { details: e.details } : {}) } };
    }
    if (e instanceof HttpException) {
      const status = e.getStatus();
      const resp = e.getResponse();
      const raw = typeof resp === 'object' && resp ? (resp as Record<string, unknown>).message : resp;
      if (status === 400 && Array.isArray(raw)) {
        return { status, body: { code: 'VALIDATION_FAILED', message: 'Invalid request', details: raw } };
      }
      const message = status >= 500 ? 'Internal error' : typeof raw === 'string' ? raw : e.message;
      return { status, body: { code: HTTP_CODES[status] ?? (status >= 500 ? 'INTERNAL' : 'ERROR'), message } };
    }
    return { status: 500, body: { code: 'INTERNAL', message: 'Internal error' } };
  }
}
