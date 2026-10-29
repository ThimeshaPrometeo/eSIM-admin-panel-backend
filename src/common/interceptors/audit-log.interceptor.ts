// Every successful POST/PUT/PATCH/DELETE must have recorded an audit entry (architecture §5.6). In development
// and test a missing entry fails the request; in production it is a warning.
import { Inject, Injectable, Logger, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { map, type Observable } from 'rxjs';
import { APP_ENV } from '../../config/config.module';
import type { AppEnv } from '../../config/env';
import { currentContext } from '../context/request-context';
import { SKIP_AUDIT_CHECK } from '../decorators';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

@Injectable()
export class AuditLogInterceptor implements NestInterceptor {
  private readonly logger = new Logger('Audit');

  constructor(private readonly reflector: Reflector, @Inject(APP_ENV) private readonly env: AppEnv) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest<Request>();
    const skip = this.reflector.getAllAndOverride<string | undefined>(SKIP_AUDIT_CHECK, [ctx.getHandler(), ctx.getClass()]);
    return next.handle().pipe(map((value: unknown) => {
      const store = currentContext();
      if (MUTATING.has(req.method) && !skip && store && store.auditEntries === 0) {
        const msg = `AUDIT_MISSING: ${req.method} ${req.route?.path ?? req.path} recorded no audit entry`;
        if (this.env.nodeEnv === 'production') this.logger.warn(msg);
        else throw new Error(msg);
      }
      return value;
    }));
  }
}
