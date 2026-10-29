import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/tenant/client';
import type { Scope } from '../../common/scope/scope.types';
import type { Tx } from '../../prisma/tenant-client';
import { TenantDb } from '../../prisma/tenant-db.service';
import { translate } from '../users/users.repository';

const withOwner = { owner: { select: { id: true, username: true, email: true, fullName: true, status: true } } } as const;

@Injectable()
export class ResellersRepository {
  constructor(private readonly tenantDb: TenantDb) {}

  private db(scope: Scope, tx?: Tx) {
    return tx ?? this.tenantDb.client(scope);
  }

  /** Reseller-kind scopes only ever find their own profile. */
  private idWhere(scope: Scope, id: number) {
    if (scope.kind === 'reseller' && scope.resellerId !== id) return { id: -1, tenantId: scope.tenantId };
    return { id, tenantId: scope.tenantId };
  }

  find(scope: Scope, id: number, tx?: Tx) {
    return this.db(scope, tx).resellerProfile.findFirst({ where: this.idWhere(scope, id), include: withOwner });
  }

  async list(scope: Scope, f: { status?: 'active' | 'suspended'; q?: string }, skip: number, take: number, order: 'asc' | 'desc') {
    const where: Prisma.ResellerProfileWhereInput = {
      tenantId: scope.tenantId, ...(f.status ? { status: f.status } : {}),
      ...(f.q ? { OR: [{ companyName: { contains: f.q } }, { contactEmail: { contains: f.q } }] } : {}),
    };
    const db = this.db(scope);
    const [data, total] = await Promise.all([
      db.resellerProfile.findMany({ where, include: withOwner, skip, take, orderBy: { id: order } }),
      db.resellerProfile.count({ where }),
    ]);
    return { data, total };
  }

  /** CHECK chk_users_reseller_link: profile first (no owner), then the user, then the owner link. */
  async createWithOwner(scope: Scope, profile: Omit<Prisma.ResellerProfileUncheckedCreateInput, 'tenantId'>,
    owner: Omit<Prisma.UserUncheckedCreateInput, 'tenantId' | 'resellerId' | 'role'>, tx: Tx) {
    const p = await tx.resellerProfile.create({ data: { ...profile, tenantId: scope.tenantId, ownerUserId: null } });
    const u = await tx.user.create({ data: { ...owner, tenantId: scope.tenantId, role: 'reseller', resellerId: p.id } }).catch(translate);
    await tx.resellerProfile.updateMany({ where: { id: p.id, tenantId: scope.tenantId }, data: { ownerUserId: u.id } });
    return { profileId: p.id, userId: u.id };
  }

  async update(scope: Scope, id: number, data: Prisma.ResellerProfileUncheckedUpdateManyInput, tx: Tx): Promise<boolean> {
    const { count } = await tx.resellerProfile.updateMany({ where: this.idWhere(scope, id), data });
    return count === 1;
  }

  /** Suspension ends every session of the reseller's team (token_version bump). */
  async bumpTeamTokens(scope: Scope, resellerId: number, tx: Tx): Promise<void> {
    await tx.user.updateMany({ where: { tenantId: scope.tenantId, resellerId }, data: { tokenVersion: { increment: 1 } } });
  }
}
