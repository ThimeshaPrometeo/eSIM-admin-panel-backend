// Creating tenant accounts and changing their username/email across two databases (architecture §14.4):
// reserve in the platform directory -> tenant transaction -> confirm; release the reservation on failure.
import { Injectable } from '@nestjs/common';
import type { Scope } from '../../common/scope/scope.types';
import type { Tx } from '../../prisma/tenant-client';
import { TenantDb } from '../../prisma/tenant-db.service';
import { LoginDirectoryService } from '../../platform/login-directory.service';
import { AccountStores } from '../auth/account-stores.service';
import { AuthService } from '../auth/auth.service';

@Injectable()
export class TenantAccountsService {
  constructor(
    private readonly directory: LoginDirectoryService,
    private readonly tenantDb: TenantDb,
    private readonly auth: AuthService,
    private readonly stores: AccountStores,
  ) {}

  /** fn creates the user (and anything else) in one tenant transaction and returns the new user's ID. */
  async create<T extends { userId: number }>(scope: Scope, ids: { username: string; email: string }, fn: (tx: Tx) => Promise<T>): Promise<T> {
    const reserved = await this.directory.reserve({ type: 'tenant_user', tenantId: scope.tenantId }, [
      { type: 'username', value: ids.username }, { type: 'email', value: ids.email },
    ]);
    let result: T;
    try {
      result = await this.tenantDb.runInTx(scope, fn);
    } catch (err) {
      await this.directory.release(reserved);
      throw err;
    }
    await this.directory.confirm(reserved, result.userId);
    return result;
  }

  /** Changes a username or email: reserve the new value, update in the tenant tx, confirm, drop the old value. */
  async changeIdentifier(scope: Scope, userId: number, type: 'username' | 'email', oldValue: string, newValue: string, fn: (tx: Tx) => Promise<void>): Promise<void> {
    if (oldValue.toLowerCase() === newValue.trim().toLowerCase()) {
      await this.tenantDb.runInTx(scope, fn);
      return;
    }
    const principal = { type: 'tenant_user' as const, tenantId: scope.tenantId };
    const reserved = await this.directory.reserve(principal, [{ type, value: newValue }]);
    try {
      await this.tenantDb.runInTx(scope, fn);
    } catch (err) {
      await this.directory.release(reserved);
      throw err;
    }
    await this.directory.confirm(reserved, userId);
    await this.directory.removeActive(principal, type, oldValue, userId);
  }

  /** "Set your password" for a new account, or an admin-triggered reset (admins never see passwords). */
  sendPasswordLink(scope: Scope, userId: number, purpose: 'welcome' | 'reset'): Promise<void> {
    return this.auth.sendResetLink(this.stores.tenantSystem(scope.tenantId, `password link (${purpose})`), userId, purpose);
  }
}
