import { Injectable } from '@nestjs/common';
import { Prisma, type User } from '../../generated/tenant/client';
import type { Role } from '../../generated/tenant/enums';
import type { Scope } from '../../common/scope/scope.types';
import { ScopeService } from '../../common/scope/scope.service';
import { ConflictError } from '../../common/utils/errors';
import type { Tx } from '../../prisma/tenant-client';
import { TenantDb } from '../../prisma/tenant-db.service';

export interface UserFilter {
  roles: Role[];
  status?: 'active' | 'disabled';
  q?: string;
}

/** Translates Prisma errors so they never leave the repository (CONVENTIONS: Errors). */
export function translate(err: unknown): never {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
    throw new ConflictError('ALREADY_EXISTS', 'A record with these values already exists');
  }
  throw err;
}

@Injectable()
export class UsersRepository {
  constructor(private readonly tenantDb: TenantDb, private readonly scopes: ScopeService) {}

  private db(scope: Scope, tx?: Tx) {
    return tx ?? this.tenantDb.client(scope);
  }

  /** Scoped load: reseller-kind scopes only ever see users of their own reseller. */
  find(scope: Scope, id: number, tx?: Tx): Promise<User | null> {
    return this.db(scope, tx).user.findFirst({ where: { id, ...this.scopes.where(scope) } });
  }

  async list(scope: Scope, f: UserFilter, skip: number, take: number, order: 'asc' | 'desc') {
    const where: Prisma.UserWhereInput = {
      ...this.scopes.where(scope), role: { in: f.roles }, ...(f.status ? { status: f.status } : {}),
      ...(f.q ? { OR: [{ username: { contains: f.q } }, { email: { contains: f.q } }, { fullName: { contains: f.q } }] } : {}),
    };
    const db = this.db(scope);
    const [data, total] = await Promise.all([
      db.user.findMany({ where, skip, take, orderBy: { id: order } }),
      db.user.count({ where }),
    ]);
    return { data, total };
  }

  create(scope: Scope, data: Omit<Prisma.UserUncheckedCreateInput, 'tenantId'>, tx: Tx): Promise<User> {
    return tx.user.create({ data: { ...data, tenantId: scope.tenantId } }).catch(translate);
  }

  /** Scoped update; count 0 = not found in scope. */
  async update(scope: Scope, id: number, data: Prisma.UserUncheckedUpdateManyInput, tx?: Tx): Promise<boolean> {
    const { count } = await this.db(scope, tx).user.updateMany({ where: { id, ...this.scopes.where(scope) }, data }).catch(translate);
    return count === 1;
  }

  countActiveAdmins(scope: Scope, tx?: Tx): Promise<number> {
    return this.db(scope, tx).user.count({ where: { tenantId: scope.tenantId, role: 'admin', status: 'active' } });
  }

  async clearSecondFactor(scope: Scope, id: number, tx: Tx): Promise<void> {
    await tx.mfaRecoveryCode.deleteMany({ where: { tenantId: scope.tenantId, userId: id } });
    await tx.webauthnCredential.deleteMany({ where: { tenantId: scope.tenantId, userId: id } });
    await tx.user.updateMany({
      where: { id, tenantId: scope.tenantId },
      data: { twoFactorEnabled: false, twoFactorSecret: null, mfaEnrolledAt: null, tokenVersion: { increment: 1 } },
    });
  }

  staffRoleExists(scope: Scope, id: number, tx?: Tx): Promise<boolean> {
    return this.db(scope, tx).staffRole.count({ where: { id, tenantId: scope.tenantId } }).then((n) => n === 1);
  }
}
