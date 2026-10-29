import { Injectable } from '@nestjs/common';
import type { Scope } from '../../common/scope/scope.types';
import type { Tx } from '../../prisma/tenant-client';
import { TenantDb } from '../../prisma/tenant-db.service';

@Injectable()
export class SettingsRepository {
  constructor(private readonly tenantDb: TenantDb) {}

  async all(scope: Scope, tx?: Tx): Promise<Map<string, unknown>> {
    const rows = await (tx ?? this.tenantDb.client(scope)).setting.findMany({ where: { tenantId: scope.tenantId } });
    return new Map(rows.map((r) => [r.key, r.value]));
  }

  async put(scope: Scope, key: string, value: unknown, userId: number | null, tx: Tx): Promise<void> {
    const json = value as object;
    const { count } = await tx.setting.updateMany({ where: { tenantId: scope.tenantId, key }, data: { value: json, updatedByUserId: userId } });
    // First write of a key: create; a parallel first write loses with P2002 and is retried as an update.
    if (count === 0) {
      try {
        await tx.setting.create({ data: { tenantId: scope.tenantId, key, value: json, updatedByUserId: userId } });
      } catch {
        await tx.setting.updateMany({ where: { tenantId: scope.tenantId, key }, data: { value: json, updatedByUserId: userId } });
      }
    }
  }
}
