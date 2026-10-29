import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { ScopeService } from '../../common/scope/scope.service';
import type { AuthUser } from '../../common/scope/scope.types';
import { PlatformAuditService } from '../../platform/platform-audit.service';
import { PlatformPrismaService } from '../../prisma/platform-prisma.service';
import { TenantDb } from '../../prisma/tenant-db.service';
import { PlatformAccountStore, TenantAccountStore, type AccountStore } from './account-store';

@Injectable()
export class AccountStores {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly platform: PlatformPrismaService,
    private readonly audit: AuditService,
    private readonly platformAudit: PlatformAuditService,
    private readonly scopes: ScopeService,
  ) {}

  /** For flows without a signed-in user (login, reset): a logged system scope. The lease must be held. */
  tenantSystem(tenantId: number, reason: string): AccountStore {
    return new TenantAccountStore(tenantId, this.scopes.system(tenantId, `account: ${reason}`), this.tenantDb, this.audit);
  }

  platformStore(): AccountStore {
    return new PlatformAccountStore(this.platform, this.platformAudit);
  }

  /** The signed-in user's own account, audited with their own scope. */
  forUser(user: AuthUser): AccountStore {
    if (user.kind === 'platform') return this.platformStore();
    return new TenantAccountStore(user.tenantId, this.scopes.forUser(user), this.tenantDb, this.audit);
  }
}
