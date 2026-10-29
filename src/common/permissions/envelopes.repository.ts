// Platform-side envelopes (D23): tenant features, role envelopes and the versions that key the cache (D55).
import { Injectable } from '@nestjs/common';
import type { EnvelopeRole, Level } from '../../config/permission-catalogue';
import { PlatformPrismaService } from '../../prisma/platform-prisma.service';

export const ROLE_ENVELOPES_VERSION_KEY = 'role_envelopes_version';
export const CATALOGUE_HASH_KEY = 'permission_catalogue_hash';

@Injectable()
export class EnvelopesRepository {
  constructor(private readonly platform: PlatformPrismaService) {}

  async activeModules(): Promise<string[]> {
    const rows = await this.platform.client.permissionModule.findMany({
      where: { isActive: true }, orderBy: { sortOrder: 'asc' }, select: { key: true },
    });
    return rows.map((r) => r.key);
  }

  async tenantEnvelope(tenantId: number): Promise<Map<string, Level>> {
    const rows = await this.platform.client.tenantFeature.findMany({ where: { tenantId } });
    return new Map(rows.map((r) => [r.moduleKey, r.maxLevel]));
  }

  async roleEnvelope(role: EnvelopeRole): Promise<Map<string, Level>> {
    const rows = await this.platform.client.roleEnvelope.findMany({ where: { role } });
    return new Map(rows.map((r) => [r.moduleKey, r.maxLevel]));
  }

  /** The two platform-side cache keys: one small indexed read each. */
  async versions(tenantId: number): Promise<{ features: number; roleEnvelopes: number }> {
    const [tenant, meta] = await Promise.all([
      this.platform.client.tenant.findUnique({ where: { id: tenantId }, select: { featuresVersion: true } }),
      this.platform.client.platformMeta.findUnique({ where: { key: ROLE_ENVELOPES_VERSION_KEY } }),
    ]);
    return { features: tenant?.featuresVersion ?? 0, roleEnvelopes: Number(meta?.value ?? 0) };
  }
}
