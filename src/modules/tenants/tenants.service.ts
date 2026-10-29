// Platform-owner API (endpoints.md "tenants", permissions.md §8): registry, tenant status, envelopes, migration
// reports. Platform database only, never tenant business data; every change in platform_audit_logs.
import { Injectable } from '@nestjs/common';
import { ADMIN_LOCKED_MODULES, MODULE_KEYS, type EnvelopeRole } from '../../config/permission-catalogue';
import { ROLE_ENVELOPES_VERSION_KEY } from '../../common/permissions/envelopes.repository';
import type { AuthUser } from '../../common/scope/scope.types';
import { ConflictError, NotFoundError, ValidationError } from '../../common/utils/errors';
import { PlatformAccess } from '../../platform/platform-access';
import { PlatformAuditService } from '../../platform/platform-audit.service';
import { TenantConnectionManager } from '../../prisma/tenant-connection-manager';
import { TenantDb } from '../../prisma/tenant-db.service';
import type { EnvelopeEntryDto } from './dto/tenants.dto';

const ROLES: readonly EnvelopeRole[] = ['admin', 'staff', 'reseller', 'assistant'];

function checkEntries(entries: EnvelopeEntryDto[]): void {
  const bad = entries.filter((e) => !MODULE_KEYS.has(e.module)).map((e) => `${e.module}: unknown module`);
  const keys = entries.map((e) => e.module);
  if (new Set(keys).size !== keys.length) bad.push('a module is listed twice');
  if (bad.length) throw new ValidationError('INVALID_ENVELOPE', 'Invalid envelope', bad);
}

@Injectable()
export class TenantsService {
  constructor(
    private readonly access: PlatformAccess,
    private readonly audit: PlatformAuditService,
    private readonly connections: TenantConnectionManager,
    private readonly tenantDb: TenantDb,
  ) {}

  private db(reason: string) {
    return this.access.crossTenant(`platform API: ${reason}`);
  }

  private present(t: { id: number; slug: string; name: string; status: string; currency: string; timezone: string;
    provisioningStep: string | null; provisioningError: string | null; activatedAt: Date | null;
    database: { dbName: string; host: string; schemaVersion: string | null; schemaStatus: string; lastMigrationError: string | null } | null }, detail: boolean) {
    return {
      id: t.id, slug: t.slug, name: t.name, status: t.status, currency: t.currency, timezone: t.timezone,
      provisioningStep: t.provisioningStep, provisioningError: t.provisioningError, activatedAt: t.activatedAt?.toISOString() ?? null,
      schemaVersion: t.database?.schemaVersion ?? null, schemaStatus: t.database?.schemaStatus ?? null,
      lastMigrationError: t.database?.lastMigrationError ?? null,
      ...(detail && t.database ? { database: { name: t.database.dbName, host: t.database.host } } : {}),
    };
  }

  async list() {
    const rows = await this.db('tenant list').tenant.findMany({ include: { database: true }, orderBy: { id: 'asc' } });
    return { data: rows.map((t) => this.present(t, false)) };
  }

  async get(id: number) {
    const t = await this.db('tenant detail').tenant.findUnique({ where: { id }, include: { database: true } });
    if (!t) throw new NotFoundError();
    return this.present(t, true);
  }

  async update(user: AuthUser, id: number, dto: { name?: string; status?: 'active' | 'suspended' }) {
    const db = this.db('tenant update');
    const before = await db.tenant.findUnique({ where: { id } });
    if (!before) throw new NotFoundError();
    if (dto.status && !['active', 'suspended'].includes(before.status)) {
      throw new ConflictError('TENANT_NOT_READY', `A ${before.status} tenant can't be activated or suspended here`);
    }
    await db.tenant.update({ where: { id }, data: { ...(dto.name ? { name: dto.name } : {}), ...(dto.status ? { status: dto.status } : {}) } });
    this.connections.invalidate(id);
    if (dto.name && (dto.status ?? before.status) === 'active') {
      // The tenant DB keeps a copy of the name (schema-tenant.md, Tenant model).
      await this.tenantDb.withTenant(id, async () => {
        await this.tenantDb.client({ tenantId: id }).tenant.updateMany({ where: { id }, data: { name: dto.name! } });
      });
    }
    await this.audit.record({ actorType: 'platform_user', actorUserId: user.id, tenantId: id, action: 'tenant.updated', entityType: 'tenant', entityId: id,
      before: { name: before.name, status: before.status }, after: dto });
    return this.get(id);
  }

  async modules() {
    const rows = await this.db('permission catalogue').permissionModule.findMany({ orderBy: { sortOrder: 'asc' } });
    return { data: rows.map((m) => ({ key: m.key, label: m.label, description: m.description, isActive: m.isActive, defaultForAllTenants: m.defaultForAllTenants })) };
  }

  async features(id: number) {
    const db = this.db('tenant features');
    if (!(await db.tenant.findUnique({ where: { id } }))) throw new NotFoundError();
    const rows = await db.tenantFeature.findMany({ where: { tenantId: id }, orderBy: { moduleKey: 'asc' } });
    return { data: rows.map((r) => ({ module: r.moduleKey, maxLevel: r.maxLevel })) };
  }

  /** Replaces the tenant envelope; bumps tenants.features_version in the same transaction (D55). */
  async setFeatures(user: AuthUser, id: number, entries: EnvelopeEntryDto[]) {
    checkEntries(entries);
    const db = this.db('tenant features update');
    if (!(await db.tenant.findUnique({ where: { id } }))) throw new NotFoundError();
    const before = await this.features(id);
    await db.$transaction(async (tx) => {
      await tx.tenantFeature.deleteMany({ where: { tenantId: id } });
      const granted = entries.filter((e) => e.maxLevel !== 'none');
      if (granted.length) {
        await tx.tenantFeature.createMany({ data: granted.map((e) => ({ tenantId: id, moduleKey: e.module, maxLevel: e.maxLevel as 'view' | 'manage', updatedByUserId: user.id })) });
      }
      await tx.tenant.update({ where: { id }, data: { featuresVersion: { increment: 1 } } });
    });
    await this.audit.record({ actorType: 'platform_user', actorUserId: user.id, tenantId: id, action: 'tenant.features_replaced', entityType: 'tenant', entityId: id, before: before.data, after: entries });
    return this.features(id);
  }

  async roleEnvelopes() {
    const rows = await this.db('role envelopes').roleEnvelope.findMany({ orderBy: [{ role: 'asc' }, { moduleKey: 'asc' }] });
    const out: Record<string, Array<{ module: string; maxLevel: string }>> = Object.fromEntries(ROLES.map((r) => [r, []]));
    for (const r of rows) out[r.role]!.push({ module: r.moduleKey, maxLevel: r.maxLevel });
    return out;
  }

  /** Admin's envelope can't drop users/staff_roles/settings below manage, so a tenant can't lock itself out. */
  async setRoleEnvelope(user: AuthUser, role: string, entries: EnvelopeEntryDto[]) {
    if (!ROLES.includes(role as EnvelopeRole)) throw new NotFoundError();
    checkEntries(entries);
    if (role === 'admin') {
      const locked = ADMIN_LOCKED_MODULES.filter((m) => entries.find((e) => e.module === m)?.maxLevel !== 'manage');
      if (locked.length) throw new ValidationError('ADMIN_ENVELOPE_LOCKED', 'Admins must keep manage on these modules', locked);
    }
    if (role === 'assistant' && entries.some((e) => e.module === 'team' && e.maxLevel !== 'none')) {
      throw new ValidationError('INVALID_ENVELOPE', 'Assistants never get team');
    }
    const before = (await this.roleEnvelopes())[role];
    const db = this.db('role envelope update');
    await db.$transaction(async (tx) => {
      await tx.roleEnvelope.deleteMany({ where: { role: role as EnvelopeRole } });
      const granted = entries.filter((e) => e.maxLevel !== 'none');
      if (granted.length) {
        await tx.roleEnvelope.createMany({ data: granted.map((e) => ({ role: role as EnvelopeRole, moduleKey: e.module, maxLevel: e.maxLevel as 'view' | 'manage', updatedByUserId: user.id })) });
      }
      const meta = await tx.platformMeta.findUnique({ where: { key: ROLE_ENVELOPES_VERSION_KEY } });
      await tx.platformMeta.upsert({
        where: { key: ROLE_ENVELOPES_VERSION_KEY },
        create: { key: ROLE_ENVELOPES_VERSION_KEY, value: 1 },
        update: { value: Number(meta?.value ?? 0) + 1 },
      });
    });
    await this.audit.record({ actorType: 'platform_user', actorUserId: user.id, action: 'role_envelope.replaced', entityType: 'role_envelope', entityId: role, before, after: entries });
    return (await this.roleEnvelopes())[role];
  }

  async migrationRuns() {
    const rows = await this.db('migration runs').tenantMigrationRun.findMany({ orderBy: { id: 'desc' }, take: 100 });
    return { data: rows.map((r) => ({ id: r.id, targetVersion: r.targetVersion, status: r.status, startedBy: r.startedBy, summary: r.summary,
      startedAt: r.startedAt.toISOString(), finishedAt: r.finishedAt?.toISOString() ?? null })) };
  }

  async migrationRun(id: number) {
    const r = await this.db('migration run').tenantMigrationRun.findUnique({ where: { id }, include: { results: { orderBy: { tenantId: 'asc' } } } });
    if (!r) throw new NotFoundError();
    return {
      id: r.id, targetVersion: r.targetVersion, status: r.status, summary: r.summary, startedAt: r.startedAt.toISOString(), finishedAt: r.finishedAt?.toISOString() ?? null,
      results: r.results.map((x) => ({ tenantId: x.tenantId, fromVersion: x.fromVersion, toVersion: x.toVersion, outcome: x.outcome, error: x.error, durationMs: x.durationMs })),
    };
  }
}
