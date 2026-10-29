// Named rate limits (architecture §9). Every route gets `default` unless it names another with @Throttle(name).
// In-memory storage: fine for one instance.
import { createHash } from 'node:crypto';
import type { ExecutionContext } from '@nestjs/common';
import type { ThrottlerModuleOptions } from '@nestjs/throttler';
import type { Request } from 'express';
import { THROTTLE, type ThrottleName } from '../decorators';

function routeThrottle(ctx: ExecutionContext): ThrottleName | undefined {
  return (Reflect.getMetadata(THROTTLE, ctx.getHandler()) ?? Reflect.getMetadata(THROTTLE, ctx.getClass())) as
    | ThrottleName
    | undefined;
}

function ip(req: Request): string {
  return req.ip ?? req.socket.remoteAddress ?? 'unknown';
}

function bodyField(req: Request, name: string): string {
  const v = (req.body as Record<string, unknown> | undefined)?.[name];
  return typeof v === 'string' ? v.trim().toLowerCase() : '';
}

/** Login: per IP + username; the 2FA step has no username, so it is per IP + 2FA-step cookie. */
function loginKey(req: Request): string {
  const username = bodyField(req, 'username');
  if (username) return `${ip(req)}|${username}`;
  const step = (req.cookies as Record<string, string> | undefined)?.esim_mfa;
  return `${ip(req)}|mfa:${step ? createHash('sha256').update(step).digest('hex').slice(0, 32) : '-'}`;
}

/** Per session where there is one (password changes happen while logged in), otherwise per IP. */
function sessionKey(req: Request): string {
  const cookie = (req.cookies as Record<string, string> | undefined)?.esim_session;
  return cookie ? createHash('sha256').update(cookie).digest('hex').slice(0, 32) : ip(req);
}

export function throttlerOptions(webhookPerMinute: number): ThrottlerModuleOptions {
  const MIN = 60_000;
  const named = (name: ThrottleName, limit: number, ttl: number, tracker: (req: Request) => string) => ({
    name, limit, ttl,
    skipIf: (ctx: ExecutionContext) => routeThrottle(ctx) !== name,
    getTracker: (req: Record<string, unknown>) => tracker(req as unknown as Request),
  });
  return {
    throttlers: [
      { name: 'default', limit: 300, ttl: MIN, skipIf: (ctx: ExecutionContext) => routeThrottle(ctx) !== undefined },
      named('login', 5, 15 * MIN, loginKey),
      named('password', 5, 15 * MIN, sessionKey),
      named('forgot', 5, 60 * MIN, ip),
      named('webhook', webhookPerMinute, MIN, ip),
    ],
  };
}
