// Turns verified JWT claims into the request's AuthUser (architecture §5.1, §14.3): one read of the account in
// its own database. Any mismatch is the same generic 401.
import { Injectable } from '@nestjs/common';
import { currentContext } from '../../common/context/request-context';
import { ScopeService } from '../../common/scope/scope.service';
import type { AuthUser, TenantRole } from '../../common/scope/scope.types';
import { AuthError } from '../../common/utils/errors';
import { PlatformPrismaService } from '../../prisma/platform-prisma.service';
import { TenantDb } from '../../prisma/tenant-db.service';
import type { SessionClaims } from './session.types';

@Injectable()
export class PrincipalLoader {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly platform: PlatformPrismaService,
    private readonly scopes: ScopeService,
  ) {}

  async fromClaims(c: SessionClaims): Promise<AuthUser> {
    if (!Number.isInteger(c.sub) || !Number.isInteger(c.tv)) throw new AuthError();
    if (c.kind === 'platform') return this.platformUser(c);
    if (c.kind !== 'tenant' || !Number.isInteger(c.tid)) throw new AuthError();
    const tenantId = c.tid as number;
    await this.tenantDb.attach(tenantId);
    const scope = this.scopes.system(tenantId, 'auth');
    const db = this.tenantDb.client(scope);
    const [u, tenant] = await Promise.all([
      db.user.findFirst({ where: { id: c.sub, tenantId }, include: { reseller: { select: { status: true } } } }),
      db.tenant.findFirst({ select: { grantsVersion: true } }),
    ]);
    if (!u || !tenant || u.status !== 'active' || u.tokenVersion !== c.tv) throw new AuthError();
    if ((u.role === 'reseller' || u.role === 'assistant') && u.reseller?.status !== 'active') throw new AuthError();
    const user: AuthUser = {
      kind: 'tenant', id: u.id, tenantId, role: u.role as TenantRole, resellerId: u.resellerId, staffRoleId: u.staffRoleId,
      mustChangePassword: u.mustChangePassword, mfaEnrolled: u.mfaEnrolledAt !== null,
      permissionsVersion: u.permissionsVersion, grantsVersion: tenant.grantsVersion,
    };
    const ctx = currentContext();
    if (ctx) ctx.actor = { type: 'user', userId: u.id, role: u.role, tenantId, ...(u.resellerId ? { resellerId: u.resellerId } : {}) };
    return user;
  }

  private async platformUser(c: SessionClaims): Promise<AuthUser> {
    const u = await this.platform.client.platformUser.findUnique({ where: { id: c.sub } });
    if (!u || u.status !== 'active' || u.tokenVersion !== c.tv) throw new AuthError();
    const ctx = currentContext();
    if (ctx) ctx.actor = { type: 'user', platformUserId: u.id, role: 'platform_owner' };
    return { kind: 'platform', id: u.id, role: 'platform_owner', mustChangePassword: u.mustChangePassword, mfaEnrolled: u.mfaEnrolledAt !== null };
  }
}
