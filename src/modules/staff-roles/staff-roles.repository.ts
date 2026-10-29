import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/tenant/client';
import type { Scope } from '../../common/scope/scope.types';
import { ConflictError } from '../../common/utils/errors';
import type { Tx } from '../../prisma/tenant-client';
import { TenantDb } from '../../prisma/tenant-db.service';
import type { CleanGrant } from './grants';

const withGrants = { permissions: true, _count: { select: { users: true } } } as const;

function uniqueName(err: unknown): never {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
    throw new ConflictError('STAFF_ROLE_NAME_TAKEN', 'A staff role with this name exists');
  }
  throw err;
}

@Injectable()
export class StaffRolesRepository {
  constructor(private readonly tenantDb: TenantDb) {}

  private db(scope: Scope, tx?: Tx) {
    return tx ?? this.tenantDb.client(scope);
  }

  find(scope: Scope, id: number, tx?: Tx) {
    return this.db(scope, tx).staffRole.findFirst({ where: { id, tenantId: scope.tenantId }, include: withGrants });
  }

  list(scope: Scope) {
    return this.db(scope).staffRole.findMany({ where: { tenantId: scope.tenantId }, include: withGrants, orderBy: { name: 'asc' } });
  }

  create(scope: Scope, name: string, description: string | null, tx: Tx) {
    return tx.staffRole.create({ data: { tenantId: scope.tenantId, name, description } }).catch(uniqueName);
  }

  async update(scope: Scope, id: number, data: { name?: string; description?: string }, tx: Tx): Promise<void> {
    await tx.staffRole.updateMany({ where: { id, tenantId: scope.tenantId }, data }).catch(uniqueName);
  }

  async delete(scope: Scope, id: number, tx: Tx): Promise<void> {
    await tx.staffRole.deleteMany({ where: { id, tenantId: scope.tenantId } });
    await this.bumpGrantsVersion(scope, tx);
  }

  async writeGrants(scope: Scope, staffRoleId: number, grants: CleanGrant[], tx: Tx): Promise<void> {
    await tx.staffRolePermission.deleteMany({ where: { tenantId: scope.tenantId, staffRoleId } });
    if (grants.length) {
      await tx.staffRolePermission.createMany({ data: grants.map((g) => ({ tenantId: scope.tenantId, staffRoleId, ...g })) });
    }
    await this.bumpGrantsVersion(scope, tx);
  }

  /** D55: any staff-role grant change invalidates cached permissions on the next request. */
  private async bumpGrantsVersion(scope: Scope, tx: Tx): Promise<void> {
    await tx.tenant.updateMany({ where: { id: scope.tenantId }, data: { grantsVersion: { increment: 1 } } });
  }
}
