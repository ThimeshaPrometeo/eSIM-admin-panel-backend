// ScopeService (architecture §5.4): the only builder of Scope. A plain singleton, never request-scoped.
import { Injectable, Logger } from '@nestjs/common';
import type { AuthUser, Scope } from './scope.types';

@Injectable()
export class ScopeService {
  private readonly logger = new Logger('ScopeService');

  forUser(user: AuthUser): Scope {
    if (user.kind !== 'tenant') throw new Error('A platform principal has no tenant scope');
    if (user.role === 'admin' || user.role === 'staff') {
      return Object.freeze({ kind: 'tenant', tenantId: user.tenantId, userId: user.id, role: user.role });
    }
    if (!user.resellerId) throw new Error(`User ${user.id} (${user.role}) has no reseller`);
    return Object.freeze({
      kind: 'reseller', tenantId: user.tenantId, userId: user.id, role: user.role, resellerId: user.resellerId,
    });
  }

  /** Explicit, logged bypass for jobs, webhooks and system work inside one tenant (D41). */
  system(tenantId: number, reason: string): Scope {
    if (!reason || reason.trim().length < 3) throw new Error('ScopeService.system needs a reason');
    this.logger.debug(`system scope: tenant ${tenantId}, ${reason}`);
    return Object.freeze({ kind: 'system', tenantId, job: reason });
  }

  /** Prisma where fragment for the scope: tenant, plus reseller for reseller-kind scopes. */
  where(scope: Scope): { tenantId: number; resellerId?: number } {
    return scope.kind === 'reseller' ? { tenantId: scope.tenantId, resellerId: scope.resellerId } : { tenantId: scope.tenantId };
  }
}
