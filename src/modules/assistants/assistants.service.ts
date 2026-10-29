// Assistants (D11, D23, D65). Resellers manage their own team; admins and staff see an overview only
// except that admins can disable or re-enable any assistant immediately (D94).
import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { EffectivePermissionsService } from '../../common/permissions/effective-permissions.service';
import { ScopeService } from '../../common/scope/scope.service';
import type { AuthUser, Scope } from '../../common/scope/scope.types';
import { ForbiddenError, NotFoundError, ValidationError } from '../../common/utils/errors';
import { paging } from '../../common/utils/pagination';
import { minLevel, type Level } from '../../config/permission-catalogue';
import type { Tx } from '../../prisma/tenant-client';
import { TenantDb } from '../../prisma/tenant-db.service';
import { validateGrants, type GrantDto } from '../staff-roles/grants';
import { TenantAccountsService } from '../users/tenant-accounts.service';
import { presentUser } from '../users/users.presenter';
import { unusablePassword } from '../users/users.service';
import type { AssistantListQueryDto, CreateAssistantDto, UpdateAssistantDto } from './dto/assistants.dto';
import { AssistantsRepository } from './assistants.repository';

type Row = NonNullable<Awaited<ReturnType<AssistantsRepository['find']>>>;

function present(a: Row) {
  return { ...presentUser(a), permissions: a.permissions.map((p) => ({ module: p.module, canView: p.canView, canManage: p.canManage })) };
}

@Injectable()
export class AssistantsService {
  constructor(
    private readonly repo: AssistantsRepository,
    private readonly accounts: TenantAccountsService,
    private readonly permissions: EffectivePermissionsService,
    private readonly audit: AuditService,
    private readonly scopes: ScopeService,
    private readonly tenantDb: TenantDb,
  ) {}

  async list(user: AuthUser, q: AssistantListQueryDto) {
    const scope = this.scopes.forUser(user);
    const { skip, take } = paging(q);
    const { data, total } = await this.repo.list(scope, { ...(q.status ? { status: q.status } : {}), ...(q.q ? { q: q.q } : {}) }, skip, take, q.order);
    return { data: data.map(present), page: q.page, pageSize: q.pageSize, total };
  }

  async get(user: AuthUser, id: number) {
    const a = await this.repo.find(this.scopes.forUser(user), id);
    if (!a) throw new NotFoundError();
    return present(a);
  }

  async create(user: AuthUser, dto: CreateAssistantDto) {
    const scope = this.ownerScope(user);
    const grants = validateGrants(dto.permissions, await this.ceiling(user), ['team']);
    const passwordHash = await unusablePassword();
    const { userId } = await this.accounts.create(scope, dto, async (tx) => {
      const u = await this.repo.create(scope, {
        username: dto.username, email: dto.email, passwordHash, fullName: dto.fullName ?? null, phone: dto.phone ?? null,
      }, grants, tx);
      await this.audit.record(scope, { action: 'assistant.created', entityType: 'user', entityId: u.id, after: { ...presentUser(u), permissions: grants } }, tx);
      return { userId: u.id };
    });
    await this.accounts.sendPasswordLink(scope, userId, 'welcome');
    return this.get(user, userId);
  }

  async update(user: AuthUser, id: number, dto: UpdateAssistantDto) {
    const scope = this.ownerScope(user);
    const before = await this.repo.find(scope, id);
    if (!before) throw new NotFoundError();
    const data = Object.fromEntries(Object.entries(dto).filter(([, v]) => v !== undefined));
    if (Object.keys(data).length === 0) throw new ValidationError('NOTHING_TO_UPDATE', 'Nothing to update');
    const apply = async (tx: Tx) => {
      await this.repo.update(scope, id, data, tx);
      await this.audit.record(scope, { action: 'assistant.updated', entityType: 'user', entityId: id, before: presentUser(before), after: data }, tx);
    };
    if (dto.email !== undefined) await this.accounts.changeIdentifier(scope, id, 'email', before.email, dto.email, apply);
    else await this.tenantDb.runInTx(scope, apply);
    return this.get(user, id);
  }

  /** assistantPolicy.canGrant: toggles ≤ the reseller's effective permissions, never `team` (400 otherwise). */
  async replacePermissions(user: AuthUser, id: number, permissions: GrantDto[]) {
    const scope = this.ownerScope(user);
    const grants = validateGrants(permissions, await this.ceiling(user), ['team']);
    await this.tenantDb.runInTx(scope, async (tx) => {
      const before = await this.repo.find(scope, id, tx);
      if (!before) throw new NotFoundError();
      await this.repo.writeGrants(scope, id, grants, tx);
      await this.audit.record(scope, { action: 'assistant.permissions_replaced', entityType: 'user', entityId: id, before: before.permissions, after: grants }, tx);
    });
    return this.get(user, id);
  }

  async setStatus(user: AuthUser, id: number, status: 'active' | 'disabled') {
    const scope = user.role === 'admin' ? this.scopes.forUser(user) : this.ownerScope(user);
    if (scope.kind === 'reseller' && !(await this.permissions.has(user, ['team'], 'manage'))) {
      throw new ForbiddenError('PERMISSION_DENIED');
    }
    await this.tenantDb.runInTx(scope, async (tx) => {
      const before = await this.repo.find(scope, id, tx);
      if (!before) throw new NotFoundError();
      await this.repo.update(scope, id, { status, tokenVersion: { increment: 1 } }, tx);
      await this.audit.record(scope, { action: 'assistant.status_changed', entityType: 'user', entityId: id, before: { status: before.status }, after: { status } }, tx);
    });
    return this.get(user, id);
  }

  /** assistantPolicy.canManage: the reseller themself (team:manage), own assistants only (D65). */
  private ownerScope(user: AuthUser): Scope & { kind: 'reseller' } {
    const scope = this.scopes.forUser(user);
    if (scope.kind !== 'reseller' || scope.role !== 'reseller') throw new ForbiddenError('RESELLER_ONLY', 'Only the reseller manages their team');
    return scope;
  }

  /** min(assistant envelope ∩ tenant envelope, the reseller's own effective permissions). */
  private async ceiling(user: AuthUser): Promise<Record<string, Level>> {
    if (user.kind !== 'tenant') throw new ForbiddenError('RESELLER_ONLY');
    const [assistant, reseller] = await Promise.all([this.permissions.ceiling(user.tenantId, 'assistant'), this.permissions.forUser(user)]);
    return Object.fromEntries(Object.entries(assistant).map(([m, l]) => [m, minLevel(l, reseller[m] ?? 'none')]));
  }
}
