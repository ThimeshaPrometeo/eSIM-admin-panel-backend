// Staff roles and their grant matrix (D23). Every grant change bumps tenant.grants_version in the same
// transaction (D55), so cached permissions recompute on the next request.
import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { EffectivePermissionsService } from '../../common/permissions/effective-permissions.service';
import { EnvelopesRepository } from '../../common/permissions/envelopes.repository';
import { ScopeService } from '../../common/scope/scope.service';
import type { AuthUser } from '../../common/scope/scope.types';
import { ConflictError, NotFoundError } from '../../common/utils/errors';
import { PERMISSION_CATALOGUE } from '../../config/permission-catalogue';
import { TenantDb } from '../../prisma/tenant-db.service';
import { validateGrants, type CleanGrant, type GrantDto } from './grants';
import { StaffRolesRepository } from './staff-roles.repository';

@Injectable()
export class StaffRolesService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly scopes: ScopeService,
    private readonly audit: AuditService,
    private readonly permissions: EffectivePermissionsService,
    private readonly envelopes: EnvelopesRepository,
    private readonly repo: StaffRolesRepository,
  ) {}

  private present(r: { id: number; name: string; description: string | null; permissions: CleanGrant[]; _count?: { users: number } }) {
    return {
      id: r.id, name: r.name, description: r.description, userCount: r._count?.users ?? 0,
      permissions: r.permissions.map((p) => ({ module: p.module, canView: p.canView, canManage: p.canManage })),
    };
  }

  async list(user: AuthUser) {
    const scope = this.scopes.forUser(user);
    const roles = await this.repo.list(scope);
    return { data: roles.map((r) => this.present(r)) };
  }

  async get(user: AuthUser, id: number) {
    const r = await this.repo.find(this.scopes.forUser(user), id);
    if (!r) throw new NotFoundError();
    return this.present(r);
  }

  async create(user: AuthUser, dto: { name: string; description?: string; permissions: GrantDto[] }) {
    const scope = this.scopes.forUser(user);
    const grants = validateGrants(dto.permissions, await this.permissions.ceiling(scope.tenantId, 'staff'));
    const id = await this.tenantDb.runInTx(scope, async (tx) => {
      const role = await this.repo.create(scope, dto.name, dto.description ?? null, tx);
      await this.repo.writeGrants(scope, role.id, grants, tx);
      await this.audit.record(scope, { action: 'staff_role.created', entityType: 'staff_role', entityId: role.id, after: { name: dto.name, permissions: grants } }, tx);
      return role.id;
    });
    return this.get(user, id);
  }

  async update(user: AuthUser, id: number, dto: { name?: string; description?: string }) {
    const scope = this.scopes.forUser(user);
    await this.tenantDb.runInTx(scope, async (tx) => {
      const before = await this.repo.find(scope, id, tx);
      if (!before) throw new NotFoundError();
      await this.repo.update(scope, id, {
        ...(dto.name !== undefined ? { name: dto.name } : {}), ...(dto.description !== undefined ? { description: dto.description } : {}),
      }, tx);
      await this.audit.record(scope, { action: 'staff_role.updated', entityType: 'staff_role', entityId: id, before: { name: before.name, description: before.description }, after: dto }, tx);
    });
    return this.get(user, id);
  }

  async replaceGrants(user: AuthUser, id: number, permissions: GrantDto[]) {
    const scope = this.scopes.forUser(user);
    const grants = validateGrants(permissions, await this.permissions.ceiling(scope.tenantId, 'staff'));
    await this.tenantDb.runInTx(scope, async (tx) => {
      const before = await this.repo.find(scope, id, tx);
      if (!before) throw new NotFoundError();
      await this.repo.writeGrants(scope, id, grants, tx);
      await this.audit.record(scope, { action: 'staff_role.permissions_replaced', entityType: 'staff_role', entityId: id, before: before.permissions.map(strip), after: grants }, tx);
    });
    return this.get(user, id);
  }

  async remove(user: AuthUser, id: number) {
    const scope = this.scopes.forUser(user);
    await this.tenantDb.runInTx(scope, async (tx) => {
      const before = await this.repo.find(scope, id, tx);
      if (!before) throw new NotFoundError();
      if (before._count.users > 0) throw new ConflictError('STAFF_ROLE_IN_USE', 'Users still have this role');
      await this.repo.delete(scope, id, tx);
      await this.audit.record(scope, { action: 'staff_role.deleted', entityType: 'staff_role', entityId: id, before: { name: before.name } }, tx);
    });
    return { ok: true };
  }

  /** GET /permissions/modules: the catalogue, the caller's effective permissions and, for editors, the envelopes. */
  async modules(user: AuthUser) {
    const scope = this.scopes.forUser(user);
    const active = new Set(await this.envelopes.activeModules());
    const effective = await this.permissions.forUser(user);
    const editor = scope.kind === 'tenant' || user.role === 'reseller';
    return {
      modules: PERMISSION_CATALOGUE.filter((m) => active.has(m.key)).map((m) => ({ key: m.key, label: m.label, description: m.description })),
      effective,
      ...(editor && user.kind === 'tenant'
        ? {
            envelopes: scope.kind === 'tenant'
              ? { staff: await this.permissions.ceiling(user.tenantId, 'staff') }
              : { assistant: await this.permissions.ceiling(user.tenantId, 'assistant'), reseller: effective },
          }
        : {}),
    };
  }
}

function strip(p: CleanGrant): CleanGrant {
  return { module: p.module, canView: p.canView, canManage: p.canManage };
}

