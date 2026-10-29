// Platform actions (provisioning, tenant status, envelopes, platform users, ops scripts) go to
// platform_audit_logs (architecture §5.6 item 4).
import { Injectable } from '@nestjs/common';
import { currentContext } from '../common/context/request-context';
import { mask } from '../common/audit/mask';
import type { PlatformActorType } from '../generated/platform/enums';
import { PlatformPrismaService } from '../prisma/platform-prisma.service';

export interface PlatformAuditEntry {
  actorType: PlatformActorType;
  actorUserId?: number | null;
  tenantId?: number | null;
  action: string;
  entityType: string;
  entityId?: string | number | null;
  before?: unknown;
  after?: unknown;
}

@Injectable()
export class PlatformAuditService {
  constructor(private readonly platform: PlatformPrismaService) {}

  async record(e: PlatformAuditEntry): Promise<void> {
    const ctx = currentContext();
    await this.platform.client.platformAuditLog.create({
      data: {
        actorType: e.actorType,
        actorUserId: e.actorUserId ?? null,
        tenantId: e.tenantId ?? null,
        action: e.action,
        entityType: e.entityType,
        entityId: e.entityId === undefined || e.entityId === null ? null : String(e.entityId),
        ...(e.before !== undefined ? { beforeJson: mask(e.before) as object } : {}),
        ...(e.after !== undefined ? { afterJson: mask(e.after) as object } : {}),
        ip: ctx?.ip?.slice(0, 45) ?? null,
        requestId: ctx?.requestId ?? null,
      },
    });
    if (ctx) ctx.auditEntries += 1;
  }
}
