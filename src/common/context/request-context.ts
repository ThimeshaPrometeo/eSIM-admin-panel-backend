// One AsyncLocalStorage context per HTTP request, job run or script: request ID, actor and client info for the
// audit log (architecture §5.6), and the tenant leases held by this unit of work (architecture §14.2-14.3).
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { TenantLease } from '../../prisma/tenant-connection-manager';

export type ActorType = 'user' | 'job' | 'webhook' | 'system';

export interface ContextActor {
  type: ActorType;
  userId?: number;
  role?: string;
  tenantId?: number;
  resellerId?: number;
  platformUserId?: number;
  label?: string; // job name, script name
}

export interface RequestContext {
  requestId: string;
  ip?: string;
  userAgent?: string;
  actor?: ContextActor;
  leases: Map<number, TenantLease>;
  auditEntries: number;
  skipAuditCheck?: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function newContext(init: Partial<RequestContext> = {}): RequestContext {
  return { requestId: randomUUID(), leases: new Map(), auditEntries: 0, ...init };
}

export function runInContext<T>(ctx: RequestContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

export function currentContext(): RequestContext | undefined {
  return storage.getStore();
}

export function requireContext(): RequestContext {
  const ctx = storage.getStore();
  if (!ctx) throw new Error('No request/job context: wrap the work in runInContext()');
  return ctx;
}

export function releaseLeases(ctx: RequestContext): void {
  for (const lease of ctx.leases.values()) lease.release();
  ctx.leases.clear();
}
