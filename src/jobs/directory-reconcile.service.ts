// directoryReconcile (architecture §14.4): repairs what a crash between "reserve" and "confirm" left behind.
// The tenant database is the source of truth. Quick pass every 10 minutes; full pass daily.
import { Injectable, Logger } from '@nestjs/common';
import { normaliseIdentifier } from '../platform/login-directory.service';
import { PlatformAccess } from '../platform/platform-access';
import { PlatformAuditService } from '../platform/platform-audit.service';
import { TenantDb } from '../prisma/tenant-db.service';
import { ScopeService } from '../common/scope/scope.service';
import type { JobStats } from './platform-job-runner.service';

const STALE_MINUTES = 15;

@Injectable()
export class DirectoryReconcileService {
  private readonly logger = new Logger('DirectoryReconcile');

  constructor(
    private readonly access: PlatformAccess,
    private readonly tenantDb: TenantDb,
    private readonly scopes: ScopeService,
    private readonly audit: PlatformAuditService,
  ) {}

  private get db() {
    return this.access.crossTenant('directory reconcile');
  }

  /** Reservations older than 15 minutes: confirm if the tenant has that user, otherwise delete. */
  async stale(now = new Date()): Promise<JobStats> {
    const cutoff = new Date(now.getTime() - STALE_MINUTES * 60_000);
    const rows = await this.db.loginIdentifier.findMany({
      where: { status: 'reserved', principalType: 'tenant_user', reservedAt: { lt: cutoff } }, orderBy: { tenantId: 'asc' },
    });
    const stats = { checked: rows.length, confirmed: 0, deleted: 0, failedTenants: 0 };
    const byTenant = new Map<number, typeof rows>();
    for (const r of rows) byTenant.set(r.tenantId!, [...(byTenant.get(r.tenantId!) ?? []), r]);
    for (const [tenantId, list] of byTenant) {
      try {
        await this.tenantDb.withTenant(tenantId, async () => {
          const client = this.tenantDb.client(this.scopes.system(tenantId, 'directory reconcile'));
          for (const r of list) {
            const user = await client.user.findFirst({ where: { tenantId, ...(r.type === 'email' ? { email: r.value } : { username: r.value }) }, select: { id: true } });
            if (user) {
              await this.db.loginIdentifier.updateMany({ where: { id: r.id, status: 'reserved' }, data: { status: 'active', userId: user.id } });
              stats.confirmed += 1;
            } else {
              await this.db.loginIdentifier.deleteMany({ where: { id: r.id, status: 'reserved' } });
              stats.deleted += 1;
            }
          }
        });
      } catch (err) {
        stats.failedTenants += 1;
        this.logger.warn(`tenant ${tenantId}: ${(err as Error).message}`);
      }
    }
    if (stats.confirmed + stats.deleted > 0) {
      await this.audit.record({ actorType: 'job', action: 'directory.reconciled', entityType: 'login_identifiers', after: stats });
    }
    return stats;
  }

  /** Daily: every active tenant's users must be in the directory with their current username and email. */
  async full(): Promise<JobStats> {
    const tenants = await this.db.tenant.findMany({ where: { status: { in: ['active', 'suspended'] } }, select: { id: true } });
    const stats = { tenants: tenants.length, added: 0, fixed: 0, removed: 0, failedTenants: 0 };
    for (const { id: tenantId } of tenants) {
      try {
        await this.tenantDb.withTenant(tenantId, async () => {
          const client = this.tenantDb.client(this.scopes.system(tenantId, 'directory full pass'));
          const users = await client.user.findMany({ where: { tenantId }, select: { id: true, username: true, email: true } });
          const entries = await this.db.loginIdentifier.findMany({ where: { tenantId, principalType: 'tenant_user', type: { in: ['username', 'email'] } } });
          const want = new Map<string, number>();
          for (const u of users) {
            want.set(`username:${normaliseIdentifier(u.username)}`, u.id);
            want.set(`email:${normaliseIdentifier(u.email)}`, u.id);
          }
          for (const e of entries) {
            const key = `${e.type}:${e.value}`;
            const userId = want.get(key);
            if (userId === undefined) {
              if (e.status === 'active') {
                await this.db.loginIdentifier.delete({ where: { id: e.id } });
                stats.removed += 1;
              }
            } else if (e.userId !== userId || e.status !== 'active') {
              await this.db.loginIdentifier.update({ where: { id: e.id }, data: { userId, status: 'active' } });
              stats.fixed += 1;
            }
            want.delete(key);
          }
          for (const [key, userId] of want) {
            const [type, value] = [key.slice(0, key.indexOf(':')) as 'username' | 'email', key.slice(key.indexOf(':') + 1)];
            try {
              await this.db.loginIdentifier.create({ data: { type, value, principalType: 'tenant_user', tenantId, userId, status: 'active' } });
              stats.added += 1;
            } catch {
              this.logger.error(`tenant ${tenantId}: ${type} of user ${userId} is used by another account`);
            }
          }
        });
      } catch (err) {
        stats.failedTenants += 1;
        this.logger.warn(`tenant ${tenantId}: ${(err as Error).message}`);
      }
    }
    if (stats.added + stats.fixed + stats.removed > 0) {
      await this.audit.record({ actorType: 'job', action: 'directory.full_pass', entityType: 'login_identifiers', after: stats });
    }
    return stats;
  }
}
