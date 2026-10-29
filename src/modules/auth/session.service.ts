// Session and 2FA-step cookies (architecture §9): httpOnly, Secure outside development/test, SameSite from config.
import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { CookieOptions, Response } from 'express';
import { APP_ENV } from '../../config/config.module';
import type { AppEnv } from '../../config/env';
import { MFA_COOKIE, SESSION_COOKIE, type SessionClaims } from './session.types';

export const MFA_STEP_SECONDS = 300;

@Injectable()
export class SessionService {
  constructor(private readonly jwt: JwtService, @Inject(APP_ENV) private readonly env: AppEnv) {}

  private options(maxAgeSeconds: number): CookieOptions {
    return {
      httpOnly: true, secure: this.env.auth.cookieSecure, sameSite: this.env.auth.cookieSameSite, path: '/',
      maxAge: maxAgeSeconds * 1000, ...(this.env.auth.cookieDomain ? { domain: this.env.auth.cookieDomain } : {}),
    };
  }

  issue(res: Response, claims: SessionClaims): void {
    const token = this.jwt.sign({ ...claims }, { expiresIn: this.env.auth.jwtTtlSeconds, algorithm: 'HS256' });
    res.cookie(SESSION_COOKIE, token, this.options(this.env.auth.jwtTtlSeconds));
    res.clearCookie(MFA_COOKIE, { ...this.options(0), maxAge: undefined });
  }

  clear(res: Response): void {
    res.clearCookie(SESSION_COOKIE, { ...this.options(0), maxAge: undefined });
  }

  setMfaStep(res: Response, token: string): void {
    res.cookie(MFA_COOKIE, token, this.options(MFA_STEP_SECONDS));
  }
}
