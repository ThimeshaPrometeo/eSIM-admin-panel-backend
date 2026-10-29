// Resellers (endpoints.md "resellers"). Wallets join the create flow in Phase 3.
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/tenant/client';
import { AuditService } from '../../common/audit/audit.service';
import { ScopeService } from '../../common/scope/scope.service';
import type { AuthUser } from '../../common/scope/scope.types';
import { ForbiddenError, NotFoundError, ValidationError } from '../../common/utils/errors';
import { paging } from '../../common/utils/pagination';
import { TenantDb } from '../../prisma/tenant-db.service';
import { SettingsService } from '../settings/settings.service';
import { TenantAccountsService } from '../users/tenant-accounts.service';
import { unusablePassword } from '../users/users.service';
import type { CreateResellerDto, ResellerContactDto, ResellerListQueryDto, UpdateResellerDto } from './dto/resellers.dto';
import { presentOwnProfile, presentResellerForTenant } from './resellers.presenter';
import { ResellersRepository } from './resellers.repository';

function defined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

@Injectable()
export class ResellersService {
  constructor(
    private readonly repo: ResellersRepository,
    private readonly accounts: TenantAccountsService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly scopes: ScopeService,
    private readonly tenantDb: TenantDb,
  ) {}

  async list(user: AuthUser, q: ResellerListQueryDto) {
    const scope = this.scopes.forUser(user);
    const { skip, take } = paging(q);
    const { data, total } = await this.repo.list(scope, { ...(q.status ? { status: q.status } : {}), ...(q.q ? { q: q.q } : {}) }, skip, take, q.order);
    return { data: data.map(presentResellerForTenant), page: q.page, pageSize: q.pageSize, total };
  }

  async get(user: AuthUser, id: number) {
    const r = await this.repo.find(this.scopes.forUser(user), id);
    if (!r) throw new NotFoundError();
    return presentResellerForTenant(r);
  }

  async create(user: AuthUser, dto: CreateResellerDto) {
    const scope = this.scopes.forUser(user);
    const markup = await this.settings.value<string>(scope, 'default_reseller_markup_percent'); // D76
    const passwordHash = await unusablePassword();
    const { profileId, userId } = await this.accounts.create(scope, { username: dto.username, email: dto.email }, async (tx) => {
      const created = await this.repo.createWithOwner(scope, {
        companyName: dto.companyName, contactName: dto.contactName ?? dto.fullName ?? null, contactEmail: dto.contactEmail ?? dto.email,
        contactPhone: dto.contactPhone ?? null, countryIso2: dto.countryIso2 ?? null, billingAddress: dto.billingAddress ?? null,
        taxId: dto.taxId ?? null, notes: dto.notes ?? null, markupPercent: new Prisma.Decimal(markup),
      }, {
        username: dto.username, email: dto.email, passwordHash, fullName: dto.fullName ?? null, mustChangePassword: true,
        createdByUserId: scope.kind === 'system' ? null : scope.userId,
      }, tx);
      await this.audit.record(scope, {
        action: 'reseller.created', entityType: 'reseller', entityId: created.profileId, resellerId: created.profileId,
        after: { companyName: dto.companyName, ownerUsername: dto.username, markupPercent: markup },
      }, tx);
      return created;
    });
    await this.accounts.sendPasswordLink(scope, userId, 'welcome');
    return this.get(user, profileId);
  }

  async update(user: AuthUser, id: number, dto: UpdateResellerDto) {
    const scope = this.scopes.forUser(user);
    await this.tenantDb.runInTx(scope, async (tx) => {
      const before = await this.repo.find(scope, id, tx);
      if (!before) throw new NotFoundError();
      const data = defined(dto);
      if (Object.keys(data).length === 0) throw new ValidationError('NOTHING_TO_UPDATE', 'Nothing to update');
      await this.repo.update(scope, id, data, tx);
      await this.audit.record(scope, { action: 'reseller.updated', entityType: 'reseller', entityId: id, resellerId: id, before: presentResellerForTenant(before), after: data }, tx);
    });
    return this.get(user, id);
  }

  async setStatus(user: AuthUser, id: number, status: 'active' | 'suspended') {
    const scope = this.scopes.forUser(user);
    await this.tenantDb.runInTx(scope, async (tx) => {
      const before = await this.repo.find(scope, id, tx);
      if (!before) throw new NotFoundError();
      await this.repo.update(scope, id, { status }, tx);
      await this.repo.bumpTeamTokens(scope, id, tx);
      await this.audit.record(scope, { action: 'reseller.status_changed', entityType: 'reseller', entityId: id, resellerId: id, before: { status: before.status }, after: { status } }, tx);
    });
    return this.get(user, id);
  }

  /** resellerPolicy.canSetMarkup: admin only, 0-1000 %, audited; applies to usage rated from now (D76). */
  async setMarkup(user: AuthUser, id: number, markupPercent: string, reason?: string) {
    const scope = this.scopes.forUser(user);
    if (user.role !== 'admin') throw new ForbiddenError('ADMIN_ONLY', 'Only an admin can change a markup');
    const value = new Prisma.Decimal(markupPercent);
    if (value.lt(0) || value.gt(1000)) throw new ValidationError('INVALID_MARKUP', 'Markup must be 0-1000 %');
    await this.tenantDb.runInTx(scope, async (tx) => {
      const before = await this.repo.find(scope, id, tx);
      if (!before) throw new NotFoundError();
      await this.repo.update(scope, id, { markupPercent: value }, tx);
      await this.audit.record(scope, {
        action: 'reseller.markup_changed', entityType: 'reseller', entityId: id, resellerId: id,
        before: { markupPercent: before.markupPercent.toFixed(2) }, after: { markupPercent: value.toFixed(2), reason: reason ?? null },
      }, tx);
    });
    return this.get(user, id);
  }

  // ---- own profile (reseller and assistant)

  async ownProfile(user: AuthUser) {
    const scope = this.scopes.forUser(user);
    if (scope.kind !== 'reseller') throw new NotFoundError();
    const r = await this.repo.find(scope, scope.resellerId);
    if (!r) throw new NotFoundError();
    return presentOwnProfile(r);
  }

  async updateOwnProfile(user: AuthUser, dto: ResellerContactDto) {
    const scope = this.scopes.forUser(user);
    if (scope.kind !== 'reseller') throw new NotFoundError();
    const data = defined(dto);
    if (Object.keys(data).length === 0) throw new ValidationError('NOTHING_TO_UPDATE', 'Nothing to update');
    await this.tenantDb.runInTx(scope, async (tx) => {
      const before = await this.repo.find(scope, scope.resellerId, tx);
      if (!before) throw new NotFoundError();
      await this.repo.update(scope, scope.resellerId, data, tx);
      await this.audit.record(scope, { action: 'reseller.profile_updated', entityType: 'reseller', entityId: scope.resellerId, before: presentOwnProfile(before), after: data }, tx);
    });
    return this.ownProfile(user);
  }
}
