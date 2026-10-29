// Global authentication (BUILD_SPEC: @Public() opts out). After Passport, enforces mustChangePassword and, from
// go-live, 2FA enrolment for every account (D60, D86).
import { Inject, Injectable, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { APP_ENV } from '../../config/config.module';
import type { AppEnv } from '../../config/env';
import { ALLOW_MFA_ENROLMENT_ONLY, ALLOW_PASSWORD_CHANGE_ONLY, IS_PUBLIC } from '../decorators';
import type { AuthUser } from '../scope/scope.types';
import { AppError, AuthError, ForbiddenError } from '../utils/errors';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(private readonly reflector: Reflector, @Inject(APP_ENV) private readonly env: AppEnv) {
    super();
  }

  override async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;
    await super.canActivate(ctx);
    const user = ctx.switchToHttp().getRequest<{ user: AuthUser }>().user;
    if (user.mustChangePassword && !this.reflector.getAllAndOverride<boolean>(ALLOW_PASSWORD_CHANGE_ONLY, targets)) {
      throw new ForbiddenError('PASSWORD_CHANGE_REQUIRED', 'Change your password first');
    }
    if (
      this.env.auth.mfaRequiredEnforced &&
      !user.mfaEnrolled &&
      !this.reflector.getAllAndOverride<boolean>(ALLOW_MFA_ENROLMENT_ONLY, targets)
    ) {
      throw new ForbiddenError('MFA_ENROLMENT_REQUIRED', 'Set up two-factor authentication first');
    }
    return true;
  }

  override handleRequest<T>(err: unknown, user: T): T {
    if (err instanceof AppError) throw err; // e.g. 503 TENANT_MAINTENANCE keeps its status
    if (err || !user) throw new AuthError();
    return user;
  }
}
