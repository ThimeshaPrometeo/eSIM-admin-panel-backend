// npm run permissions:sync (permissions.md §2.1): writes the code catalogue to the platform DB. Existing role
// envelope rows are never overwritten (the platform owner may have changed them). Retired modules are
// deactivated, never deleted.
import type { PrismaClient } from '../generated/platform/client';
import { catalogueHash, PERMISSION_CATALOGUE, type EnvelopeRole } from '../config/permission-catalogue';
import { CATALOGUE_HASH_KEY, ROLE_ENVELOPES_VERSION_KEY } from '../common/permissions/envelopes.repository';

const ROLES: readonly EnvelopeRole[] = ['admin', 'staff', 'reseller', 'assistant'];

export async function syncPermissions(db: PrismaClient): Promise<{ added: string[]; retired: string[] }> {
  const now = new Date();
  return db.$transaction(async (tx) => {
    const existing = new Set((await tx.permissionModule.findMany({ select: { key: true } })).map((m) => m.key));
    const added: string[] = [];
    for (const [i, m] of PERMISSION_CATALOGUE.entries()) {
      const data = { label: m.label, description: m.description, sortOrder: i, isActive: true, defaultForAllTenants: m.defaultForAllTenants, syncedAt: now };
      await tx.permissionModule.upsert({ where: { key: m.key }, create: { key: m.key, ...data }, update: data });
      if (existing.has(m.key)) continue;
      added.push(m.key);
      const envelopes = ROLES.filter((r) => m.defaults[r] !== 'none').map((r) => ({ role: r, moduleKey: m.key, maxLevel: m.defaults[r] as 'view' | 'manage' }));
      if (envelopes.length) await tx.roleEnvelope.createMany({ data: envelopes, skipDuplicates: true });
      if (m.defaultForAllTenants) {
        const tenants = await tx.tenant.findMany({ where: { status: { not: 'archived' } }, select: { id: true } });
        if (tenants.length) {
          await tx.tenantFeature.createMany({ data: tenants.map((t) => ({ tenantId: t.id, moduleKey: m.key, maxLevel: 'manage' as const })), skipDuplicates: true });
          await tx.tenant.updateMany({ where: { id: { in: tenants.map((t) => t.id) } }, data: { featuresVersion: { increment: 1 } } });
        }
      }
    }
    const keys = PERMISSION_CATALOGUE.map((m) => m.key);
    const retired = (await tx.permissionModule.findMany({ where: { key: { notIn: keys }, isActive: true }, select: { key: true } })).map((m) => m.key);
    if (retired.length) await tx.permissionModule.updateMany({ where: { key: { in: retired } }, data: { isActive: false, syncedAt: now } });
    await tx.platformMeta.upsert({ where: { key: CATALOGUE_HASH_KEY }, create: { key: CATALOGUE_HASH_KEY, value: catalogueHash() }, update: { value: catalogueHash() } });
    if (added.length || retired.length) {
      const meta = await tx.platformMeta.findUnique({ where: { key: ROLE_ENVELOPES_VERSION_KEY } });
      const next = Number(meta?.value ?? 0) + 1;
      await tx.platformMeta.upsert({ where: { key: ROLE_ENVELOPES_VERSION_KEY }, create: { key: ROLE_ENVELOPES_VERSION_KEY, value: next }, update: { value: next } });
    }
    return { added, retired };
  });
}
