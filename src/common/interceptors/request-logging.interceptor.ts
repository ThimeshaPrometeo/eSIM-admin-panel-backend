// Method, path, status, duration and request ID. Never bodies or cookies.
import { Injectable, Logger, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import type { Request, Response } from 'express';
import { finalize, type Observable } from 'rxjs';
import { currentContext } from '../context/request-context';

@Injectable()
export class RequestLoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const started = Date.now();
    const req = ctx.switchToHttp().getRequest<Request>();
    const res = ctx.switchToHttp().getResponse<Response>();
    return next.handle().pipe(finalize(() => {
      this.logger.log(`${currentContext()?.requestId ?? '-'} ${req.method} ${req.path} ${res.statusCode} ${Date.now() - started}ms`);
    }));
  }
}
