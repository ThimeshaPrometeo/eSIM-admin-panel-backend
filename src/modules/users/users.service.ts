// Admin and staff accounts (endpoints.md "users"). Resellers are created via /resellers, assistants via
// /assistants; the username change and 2FA reset here apply to every tenant account.
import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { ScopeService } from '../../common/scope/scope.service';
import type { AuthUser, Scope } from '../../common/scope/scope.types';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../common/utils/errors';
import { paging, type Page } from '../../common/utils/pagination';
import type { User } from '../../generated/tenant/client';
import type { Tx } from '../../prisma/tenant-client';
import { TenantDb } from '../../prisma/tenant-db.service';
import { hashPassword, oneTimePassword } from '../auth/password';
import type { CreateUserDto, UpdateUserDto, UserListQueryDto } from './dto/users.dto';
import { TenantAccountsService } from './tenant-accounts.service';
import { userPolicy, type Denial } from './users.policy';
import { presentUser } from './users.presenter';
import { UsersRepository } from './users.repository';

export function enforce(denial: Denial): void {
  if (!denial) return;
  if (denial.conflict) throw new ConflictError(denial.code, denial.message);
  throw new ForbiddenError(denial.code, denial.message);
}

/** Password for a new account nobody knows; the user sets their own through the emailed link. */
export async function unusablePassword(): Promise<string> {
  return hashPassword(oneTimePassword() + oneTimePassword());
}

@Injectable()
export class UsersService {
  constructor(
    private readonly users: UsersRepository,
    private readonly accounts: TenantAccountsService,
    private readonly audit: AuditService,
    private readonly scopes: ScopeService,
    private readonly tenantDb: TenantDb,
  ) {}

  async list(user: AuthUser, q: UserListQueryDto): Promise<Page<ReturnType<typeof presentUser>>> {
    const scope = this.scopes.forUser(user);
    const { skip, take } = paging(q);
    const { data, total } = await this.users.list(scope, {
      roles: q.role ? [q.role] : ['admin', 'staff'], ...(q.status ? { status: q.status } : {}), ...(q.q ? { q: q.q } : {}),
    }, skip, take, q.order);
    return { data: data.map(presentUser), page: q.page, pageSize: q.pageSize, total };
  }

  async get(user: AuthUser, id: number, roles: readonly string[] = ['admin', 'staff']) {
    return presentUser(await this.load(this.scopes.forUser(user), id, roles));
  }

  async create(user: AuthUser, dto: CreateUserDto) {
    const scope = this.scopes.forUser(user);
    if (dto.role === 'admin' && !(scope.kind === 'tenant' && scope.role === 'admin')) {
      throw new ForbiddenError('ADMIN_ONLY', 'Only an admin can create an admin');
    }
    if (dto.role === 'staff' && !(dto.staffRoleId && (await this.users.staffRoleExists(scope, dto.staffRoleId)))) {
      throw new ValidationError('STAFF_ROLE_REQUIRED', 'A valid staffRoleId is required for staff');
    }
    const passwordHash = await unusablePassword();
    const { user: created } = await this.accounts.create(scope, dto, async (tx) => {
      const u = await this.users.create(scope, {
        role: dto.role, username: dto.username, email: dto.email, passwordHash, fullName: dto.fullName ?? null,
        phone: dto.phone ?? null, staffRoleId: dto.role === 'staff' ? dto.staffRoleId! : null,
        createdByUserId: scope.kind === 'system' ? null : scope.userId, mustChangePassword: true,
      }, tx);
      await this.audit.record(scope, { action: 'user.created', entityType: 'user', entityId: u.id, after: presentUser(u) }, tx);
      return { userId: u.id, user: u };
    });
    await this.accounts.sendPasswordLink(scope, created.id, 'welcome');
    return presentUser(created);
  }

  async update(user: AuthUser, id: number, dto: UpdateUserDto) {
    const scope = this.scopes.forUser(user);
    const before = await this.load(scope, id, ['admin', 'staff']);
    enforce(userPolicy.canEdit(scope, before));
    if (dto.staffRoleId !== undefined) {
      if (before.role !== 'staff') throw new ValidationError('NOT_STAFF', 'Only staff have a staff role');
      if (!(await this.users.staffRoleExists(scope, dto.staffRoleId))) throw new ValidationError('STAFF_ROLE_NOT_FOUND', 'Unknown staff role');
    }
    const staffRoleChanged = dto.staffRoleId !== undefined && dto.staffRoleId !== before.staffRoleId;
    const apply = async (tx: Tx) => {
      await this.users.update(scope, id, {
        ...(dto.fullName !== undefined ? { fullName: dto.fullName } : {}),
        ...(dto.phone !== undefined ? { phone: dto.phone } : {}),
        ...(dto.email !== undefined ? { email: dto.email } : {}),
        ...(staffRoleChanged ? { staffRoleId: dto.staffRoleId!, permissionsVersion: { increment: 1 } } : {}),
      }, tx);
      const after = await this.users.find(scope, id, tx);
      await this.audit.record(scope, { action: 'user.updated', entityType: 'user', entityId: id, before: presentUser(before), after: after && presentUser(after) }, tx);
    };
    if (dto.email !== undefined) await this.accounts.changeIdentifier(scope, id, 'email', before.email, dto.email, apply);
    else await this.tenantDb.runInTx(scope, apply);
    return this.get(user, id);
  }

  /** The only way to change any username, also for resellers and assistants (admin only, D14). */
  async changeUsername(user: AuthUser, id: number, username: string) {
    const scope = this.scopes.forUser(user);
    const before = await this.load(scope, id);
    await this.accounts.changeIdentifier(scope, id, 'username', before.username, username, async (tx) => {
      await this.users.update(scope, id, { username }, tx);
      await this.audit.record(scope, { action: 'user.username_changed', entityType: 'user', entityId: id, before: { username: before.username }, after: { username } }, tx);
    });
    return presentUser((await this.users.find(scope, id))!);
  }

  async setStatus(user: AuthUser, id: number, status: 'active' | 'disabled') {
    const scope = this.scopes.forUser(user);
    await this.tenantDb.runInTx(scope, async (tx) => {
      const before = await this.load(scope, id, ['admin', 'staff'], tx);
      enforce(userPolicy.canSetStatus(scope, before, status, await this.users.countActiveAdmins(scope, tx)));
      await this.users.update(scope, id, { status, tokenVersion: { increment: 1 } }, tx);
      await this.audit.record(scope, { action: 'user.status_changed', entityType: 'user', entityId: id, before: { status: before.status }, after: { status } }, tx);
    });
    return this.get(user, id);
  }

  async sendPasswordReset(user: AuthUser, id: number) {
    const scope = this.scopes.forUser(user);
    const target = await this.load(scope, id, ['admin', 'staff']);
    enforce(userPolicy.canEdit(scope, target));
    if (target.status !== 'active') throw new ConflictError('USER_DISABLED', 'The account is disabled');
    await this.accounts.sendPasswordLink(scope, id, 'reset');
    return { ok: true };
  }

  /** Another admin resets a user's TOTP, passkeys and recovery codes; they enrol again (D61). */
  async resetMfa(user: AuthUser, id: number, reason: string) {
    const scope = this.scopes.forUser(user);
    await this.tenantDb.runInTx(scope, async (tx) => {
      const target = await this.load(scope, id, undefined, tx);
      enforce(userPolicy.canResetMfa(scope, target));
      await this.users.clearSecondFactor(scope, id, tx);
      await this.audit.record(scope, { action: 'user.mfa_reset', entityType: 'user', entityId: id, resellerId: target.resellerId, after: { reason } }, tx);
    });
    return { ok: true };
  }

  private async load(scope: Scope, id: number, roles?: readonly string[], tx?: Tx): Promise<User> {
    const u = await this.users.find(scope, id, tx);
    if (!u || (roles && !roles.includes(u.role))) throw new NotFoundError();
    return u;
  }
}
