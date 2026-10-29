// CSRF protection for cookie auth (D15): state-changing requests need an allowed Origin (or Referer).
import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { APP_ENV } from '../../config/config.module';
import type { AppEnv } from '../../config/env';
import { ForbiddenError } from '../utils/errors';
import { SKIP_ORIGIN_CHECK } from '../decorators';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

@Injectable()
export class OriginGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, @Inject(APP_ENV) private readonly env: AppEnv) {}

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Request>();
    if (SAFE_METHODS.has(req.method)) return true;
    if (this.reflector.getAllAndOverride<boolean>(SKIP_ORIGIN_CHECK, [ctx.getHandler(), ctx.getClass()])) return true;
    const origin = req.headers.origin ?? originOf(req.headers.referer);
    if (origin && this.env.corsOrigins.includes(origin)) return true;
    throw new ForbiddenError('ORIGIN_NOT_ALLOWED', 'Request origin not allowed');
  }
}

function originOf(referer: string | undefined): string | undefined {
  if (!referer) return undefined;
  try {
    return new URL(referer).origin;
  } catch {
    return undefined;
  }
}
