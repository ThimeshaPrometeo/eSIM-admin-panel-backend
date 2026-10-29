// Opens the request context (request ID, client info, leases, audit counter) before guards run, and releases
// any tenant lease when the response closes (architecture §14.2 step 6).
import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { newContext, releaseLeases, runInContext } from './request-context';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    const header = req.headers['x-request-id'];
    const ctx = newContext({
      ip: req.ip,
      userAgent: req.headers['user-agent']?.slice(0, 255),
      ...(typeof header === 'string' && UUID.test(header) ? { requestId: header } : {}),
    });
    res.setHeader('x-request-id', ctx.requestId);
    res.once('close', () => releaseLeases(ctx));
    runInContext(ctx, () => next());
  }
}
