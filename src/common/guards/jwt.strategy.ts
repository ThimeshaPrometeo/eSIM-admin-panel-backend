// Passport JWT strategy (architecture §5.1): the JWT comes from the httpOnly session cookie. For a tenant token
// it leases that tenant's connection, then reloads the user once per request (active, token version, reseller).
import { Inject, Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import type { Request } from 'express';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { APP_ENV } from '../../config/config.module';
import type { AppEnv } from '../../config/env';
import { PrincipalLoader } from '../../modules/auth/principal.loader';
import { SESSION_COOKIE, type SessionClaims } from '../../modules/auth/session.types';
import type { AuthUser } from '../scope/scope.types';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(@Inject(APP_ENV) env: AppEnv, private readonly principals: PrincipalLoader) {
    super({
      jwtFromRequest: ExtractJwt.fromExtractors([
        (req: Request) => (req.cookies as Record<string, string> | undefined)?.[SESSION_COOKIE] ?? null,
      ]),
      secretOrKey: env.auth.jwtSecret,
      algorithms: ['HS256'],
      ignoreExpiration: false,
    });
  }

  validate(claims: SessionClaims): Promise<AuthUser> {
    return this.principals.fromClaims(claims);
  }
}
