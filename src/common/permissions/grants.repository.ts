// Tenant-side grants (D23): staff-role rows and assistant toggles. Read per request; nothing is copied.
import { Injectable } from '@nestjs/common';
import { TenantDb } from '../../prisma/tenant-db.service';
import type { Tx } from '../../prisma/tenant-client';
import type { Scope } from '../scope/scope.types';

export interface GrantRow {
  module: string;
  canView: boolean;
  canManage: boolean;
}

@Injectable()
export class GrantsRepository {
  constructor(private readonly tenantDb: TenantDb) {}

  staffRoleGrants(scope: Scope, staffRoleId: number, tx?: Tx): Promise<GrantRow[]> {
    return (tx ?? this.tenantDb.client(scope)).staffRolePermission.findMany({
      where: { tenantId: scope.tenantId, staffRoleId }, select: { module: true, canView: true, canManage: true },
    });
  }

  userGrants(scope: Scope, userId: number, tx?: Tx): Promise<GrantRow[]> {
    return (tx ?? this.tenantDb.client(scope)).userPermission.findMany({
      where: { tenantId: scope.tenantId, userId }, select: { module: true, canView: true, canManage: true },
    });
  }
}
