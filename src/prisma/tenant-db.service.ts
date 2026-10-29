// TenantDb (architecture §14.3): repositories get their client here, always the scope's tenant's, and only if
// this request/job already holds a lease for that tenant. No lease = NoTenantLeaseError, never a new connection.
import { Injectable } from '@nestjs/common';
import { currentContext, newContext, runInContext } from '../common/context/request-context';
import type { Scope } from '../common/scope/scope.types';
import type { TenantDbClient, Tx } from './tenant-client';
import { TenantConnectionManager } from './tenant-connection-manager';

export class NoTenantLeaseError extends Error {
  constructor(tenantId: number) {
    super(`No lease held for tenant ${tenantId} in this context`);
  }
}

export interface TxOptions {
  timeout?: number;
  maxWait?: number;
}

@Injectable()
export class TenantDb {
  constructor(private readonly connections: TenantConnectionManager) {}

  client(scope: Pick<Scope, 'tenantId'>): TenantDbClient {
    const lease = currentContext()?.leases.get(scope.tenantId);
    if (!lease) throw new NoTenantLeaseError(scope.tenantId);
    return lease.client;
  }

  runInTx<T>(scope: Pick<Scope, 'tenantId'>, fn: (tx: Tx) => Promise<T>, opts: TxOptions = {}): Promise<T> {
    return this.client(scope).$transaction(fn, {
      isolationLevel: 'ReadCommitted', timeout: opts.timeout ?? 10_000, maxWait: opts.maxWait ?? 5_000,
    });
  }

  /**
   * Holds a lease for the request's lifetime (JwtStrategy). The request context releases it when the response
   * closes (RequestContextMiddleware).
   */
  async attach(tenantId: number): Promise<void> {
    const ctx = currentContext();
    if (!ctx) throw new Error('attach() needs a request context');
    if (ctx.leases.has(tenantId)) return;
    ctx.leases.set(tenantId, await this.connections.acquire(tenantId));
  }

  /** Runs fn with a lease for tenantId (public auth routes, jobs, scripts); released afterwards. */
  async withTenant<T>(tenantId: number, fn: () => Promise<T>): Promise<T> {
    const outer = currentContext();
    if (outer?.leases.has(tenantId)) return fn();
    const lease = await this.connections.acquire(tenantId);
    const run = async () => {
      const ctx = currentContext()!;
      ctx.leases.set(tenantId, lease);
      try {
        return await fn();
      } finally {
        ctx.leases.delete(tenantId);
        lease.release();
      }
    };
    return outer ? run() : runInContext(newContext(), run);
  }
}
