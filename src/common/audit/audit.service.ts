// AuditService.record (architecture §5.6): called by services inside the same transaction as the change.
// Actor, IP and request ID come from the request/job context. Tenant actions go to that tenant's audit_logs.
import { Injectable } from '@nestjs/common';
import type { Tx } from '../../prisma/tenant-client';
import { TenantDb } from '../../prisma/tenant-db.service';
import { currentContext } from '../context/request-context';
import type { Scope } from '../scope/scope.types';
import { mask } from './mask';

export interface AuditEntry {
  action: string;
  entityType: string;
  entityId?: string | number | null;
  resellerId?: number | null;
  before?: unknown;
  after?: unknown;
}

function json(v: unknown): object | undefined {
  return v === undefined ? undefined : (mask(v) as object);
}

@Injectable()
export class AuditService {
  constructor(private readonly tenantDb: TenantDb) {}

  async record(scope: Scope, entry: AuditEntry, tx?: Tx): Promise<void> {
    const ctx = currentContext();
    const actor = ctx?.actor;
    const fromUser = scope.kind !== 'system';
    await (tx ?? this.tenantDb.client(scope)).auditLog.create({
      data: {
        tenantId: scope.tenantId,
        actorUserId: fromUser ? scope.userId : actor?.userId ?? null,
        actorRole: fromUser ? scope.role : actor?.role ?? null,
        actorType: fromUser ? 'user' : actor?.type ?? 'system',
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId === undefined || entry.entityId === null ? null : String(entry.entityId),
        resellerId: entry.resellerId ?? (scope.kind === 'reseller' ? scope.resellerId : null),
        ...(entry.before !== undefined ? { beforeJson: json(entry.before) } : {}),
        ...(entry.after !== undefined ? { afterJson: json(entry.after) } : {}),
        ip: ctx?.ip?.slice(0, 45) ?? null,
        userAgent: ctx?.userAgent ?? null,
        requestId: ctx?.requestId ?? null,
      },
    });
    if (ctx) ctx.auditEntries += 1;
  }
}
