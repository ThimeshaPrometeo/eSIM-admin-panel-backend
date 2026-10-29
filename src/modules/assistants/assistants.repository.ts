import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/tenant/client';
import { ScopeService } from '../../common/scope/scope.service';
import type { Scope } from '../../common/scope/scope.types';
import type { Tx } from '../../prisma/tenant-client';
import { TenantDb } from '../../prisma/tenant-db.service';
import type { CleanGrant } from '../staff-roles/grants';
import { translate } from '../users/users.repository';

const withGrants = { permissions: { select: { module: true, canView: true, canManage: true } } } as const;

@Injectable()
export class AssistantsRepository {
  constructor(private readonly tenantDb: TenantDb, private readonly scopes: ScopeService) {}

  private db(scope: Scope, tx?: Tx) {
    return tx ?? this.tenantDb.client(scope);
  }

  find(scope: Scope, id: number, tx?: Tx) {
    return this.db(scope, tx).user.findFirst({ where: { id, role: 'assistant', ...this.scopes.where(scope) }, include: withGrants });
  }

  async list(scope: Scope, f: { status?: 'active' | 'disabled'; q?: string }, skip: number, take: number, order: 'asc' | 'desc') {
    const where: Prisma.UserWhereInput = {
      ...this.scopes.where(scope), role: 'assistant', ...(f.status ? { status: f.status } : {}),
      ...(f.q ? { OR: [{ username: { contains: f.q } }, { email: { contains: f.q } }, { fullName: { contains: f.q } }] } : {}),
    };
    const db = this.db(scope);
    const [data, total] = await Promise.all([
      db.user.findMany({ where, include: withGrants, skip, take, orderBy: { id: order } }),
      db.user.count({ where }),
    ]);
    return { data, total };
  }

  async create(scope: Scope & { kind: 'reseller' }, data: { username: string; email: string; passwordHash: string; fullName: string | null; phone: string | null }, grants: CleanGrant[], tx: Tx) {
    const u = await tx.user.create({
      data: { ...data, tenantId: scope.tenantId, role: 'assistant', resellerId: scope.resellerId, createdByUserId: scope.userId, mustChangePassword: true },
    }).catch(translate);
    await this.writeGrants(scope, u.id, grants, tx);
    return u;
  }

  async update(scope: Scope, id: number, data: Prisma.UserUncheckedUpdateManyInput, tx: Tx): Promise<void> {
    await tx.user.updateMany({ where: { id, role: 'assistant', ...this.scopes.where(scope) }, data }).catch(translate);
  }

  /** Replaces the toggles and bumps the user's permissions version (D55). */
  async writeGrants(scope: Scope, userId: number, grants: CleanGrant[], tx: Tx): Promise<void> {
    await tx.userPermission.deleteMany({ where: { tenantId: scope.tenantId, userId } });
    if (grants.length) await tx.userPermission.createMany({ data: grants.map((g) => ({ tenantId: scope.tenantId, userId, ...g })) });
    await tx.user.updateMany({ where: { id: userId, tenantId: scope.tenantId }, data: { permissionsVersion: { increment: 1 } } });
  }
}
