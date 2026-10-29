// Login through the platform directory (architecture §14.4), 2FA step (D32), logout, password change and
// forgot/reset. Every failure answers with the same generic message.
import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_ENV } from '../../config/config.module';
import type { AppEnv } from '../../config/env';
import { currentContext } from '../../common/context/request-context';
import { openFromBytes } from '../../common/crypto/aes-gcm';
import { randomToken, sha256Hex } from '../../common/crypto/tokens';
import { MailService } from '../../common/mail/mail.service';
import { EffectivePermissionsService } from '../../common/permissions/effective-permissions.service';
import { ScopeService } from '../../common/scope/scope.service';
import type { AuthUser } from '../../common/scope/scope.types';
import { AuthError, ValidationError } from '../../common/utils/errors';
import { LoginDirectoryService, normaliseIdentifier } from '../../platform/login-directory.service';
import { PlatformPrismaService } from '../../prisma/platform-prisma.service';
import { TenantUnavailableError } from '../../prisma/tenant-connection-manager';
import { TenantDb } from '../../prisma/tenant-db.service';
import type { Account, AccountStore } from './account-store';
import { AccountStores } from './account-stores.service';
import { burnPasswordCheck, hashPassword, verifyPassword } from './password';
import { MFA_STEP_SECONDS } from './session.service';
import type { SessionClaims } from './session.types';
import { recoveryCodeHash, totpValid } from './totp';

export type LoginOutcome = { kind: 'session'; claims: SessionClaims } | { kind: 'mfa'; token: string };

const RESET_MINUTES = 30;

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly directory: LoginDirectoryService,
    private readonly stores: AccountStores,
    private readonly tenantDb: TenantDb,
    private readonly platform: PlatformPrismaService,
    private readonly permissions: EffectivePermissionsService,
    private readonly scopes: ScopeService,
    private readonly mail: MailService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  // ---------------------------------------------------------------- login

  async login(identifier: string, password: string): Promise<LoginOutcome> {
    const hit = await this.directory.lookup(identifier);
    if (!hit) {
      await burnPasswordCheck(password);
      throw new AuthError();
    }
    if (hit.principalType === 'platform_user') {
      return this.passwordStep(this.stores.platformStore(), hit.userId, identifier, password);
    }
    const tenantId = hit.tenantId!;
    return this.inTenant(tenantId, () =>
      this.passwordStep(this.stores.tenantSystem(tenantId, 'login'), hit.userId, identifier, password));
  }

  async verifyMfa(stepToken: string | undefined, code: string): Promise<SessionClaims> {
    if (!stepToken) throw new AuthError();
    const ch = await this.platform.client.authChallenge.findUnique({ where: { challengeHash: sha256Hex(stepToken) } });
    if (!ch || ch.purpose !== 'mfa_login' || ch.usedAt || ch.expiresAt < new Date() || ch.userId === null) throw new AuthError();
    const userId = ch.userId;
    const run = async (store: AccountStore) => {
      const acct = await store.load(userId);
      if (!acct || !acct.active || !acct.resellerActive || !acct.twoFactorEnabled || !acct.twoFactorSecret) throw new AuthError();
      this.setActor(store, acct);
      const method = await this.checkSecondFactor(store, acct, code);
      if (!method) {
        await store.recordFailure(acct.id);
        throw new AuthError();
      }
      const { count } = await this.platform.client.authChallenge.updateMany({ where: { id: ch.id, usedAt: null }, data: { usedAt: new Date() } });
      if (count !== 1) throw new AuthError();
      await store.audit(acct.id, { action: 'auth.login', after: { secondFactor: method } });
      return this.claimsFor(store, acct);
    };
    if (ch.principalType === 'platform_user') return run(this.stores.platformStore());
    const tenantId = ch.tenantId!;
    return this.inTenant(tenantId, () => run(this.stores.tenantSystem(tenantId, 'login 2FA step')));
  }

  private async passwordStep(store: AccountStore, userId: number, identifier: string, password: string): Promise<LoginOutcome> {
    const acct = await store.load(userId);
    if (!acct) {
      await burnPasswordCheck(password);
      throw new AuthError();
    }
    const value = normaliseIdentifier(identifier);
    if (value !== acct.username.toLowerCase() && value !== acct.email.toLowerCase()) {
      this.logger.warn(`DIRECTORY_MISMATCH: ${store.kind} ${store.tenantId ?? '-'} user ${acct.id}`);
      await burnPasswordCheck(password);
      throw new AuthError();
    }
    if (!acct.active || !acct.resellerActive || (acct.lockedUntil && acct.lockedUntil > new Date())) {
      await burnPasswordCheck(password);
      throw new AuthError();
    }
    if (!(await verifyPassword(password, acct.passwordHash))) {
      await store.recordFailure(acct.id);
      throw new AuthError();
    }
    await store.recordSuccess(acct.id);
    this.setActor(store, acct);
    if (acct.twoFactorEnabled) {
      const token = randomToken(32);
      await this.platform.client.authChallenge.create({
        data: {
          purpose: 'mfa_login', challengeHash: sha256Hex(token),
          principalType: store.kind === 'platform' ? 'platform_user' : 'tenant_user',
          tenantId: store.tenantId, userId: acct.id, expiresAt: new Date(Date.now() + MFA_STEP_SECONDS * 1000),
        },
      });
      await store.audit(acct.id, { action: 'auth.password_ok_2fa_required' });
      return { kind: 'mfa', token };
    }
    await store.audit(acct.id, { action: 'auth.login' });
    return { kind: 'session', claims: this.claimsFor(store, acct) };
  }

  private async checkSecondFactor(store: AccountStore, acct: Account, code: string): Promise<'totp' | 'recovery' | null> {
    const trimmed = code.trim();
    if (/^\d{6}$/.test(trimmed)) {
      const secret = openFromBytes(this.env.auth.mfaKeys, acct.twoFactorSecret!);
      return (await totpValid(secret, trimmed)) ? 'totp' : null;
    }
    return (await store.useRecoveryCode(acct.id, recoveryCodeHash(trimmed))) ? 'recovery' : null;
  }

  claimsFor(store: AccountStore, acct: Account): SessionClaims {
    return store.kind === 'platform'
      ? { sub: acct.id, kind: 'platform', role: 'platform_owner', tv: acct.tokenVersion }
      : { sub: acct.id, kind: 'tenant', tid: store.tenantId!, role: acct.role, ...(acct.resellerId ? { rid: acct.resellerId } : {}), tv: acct.tokenVersion };
  }

  // ---------------------------------------------------------------- signed-in user

  async me(user: AuthUser) {
    if (user.kind === 'platform') {
      const u = await this.platform.client.platformUser.findUniqueOrThrow({ where: { id: user.id } });
      return {
        kind: 'platform', id: u.id, username: u.username, email: u.email, fullName: u.fullName, role: 'platform_owner',
        mustChangePassword: u.mustChangePassword, mfaEnabled: u.twoFactorEnabled, permissions: {},
      };
    }
    const db = this.tenantDb.client(this.scopes.forUser(user));
    const [u, tenant] = await Promise.all([
      db.user.findFirstOrThrow({ where: { id: user.id, tenantId: user.tenantId }, include: { reseller: { select: { id: true, companyName: true, status: true } } } }),
      db.tenant.findFirstOrThrow({ select: { id: true, name: true, currency: true } }),
    ]);
    return {
      kind: 'tenant', id: u.id, username: u.username, email: u.email, fullName: u.fullName, role: u.role,
      mustChangePassword: u.mustChangePassword, mfaEnabled: u.twoFactorEnabled,
      tenant: { id: tenant.id, name: tenant.name, currency: tenant.currency },
      reseller: u.reseller ? { id: u.reseller.id, companyName: u.reseller.companyName, status: u.reseller.status } : null,
      permissions: await this.permissions.forUser(user),
    };
  }

  async logout(user: AuthUser): Promise<void> {
    await this.stores.forUser(user).audit(user.id, { action: 'auth.logout' });
  }

  async logoutAll(user: AuthUser): Promise<void> {
    const store = this.stores.forUser(user);
    await store.bumpTokenVersion(user.id);
    await store.audit(user.id, { action: 'auth.logout_all' });
  }

  /** Returns fresh claims: the token version changed, so the caller re-issues the cookie. */
  async changePassword(user: AuthUser, current: string, next: string): Promise<SessionClaims> {
    const store = this.stores.forUser(user);
    const acct = await store.load(user.id);
    if (!acct || !(await verifyPassword(current, acct.passwordHash))) {
      throw new ValidationError('INVALID_PASSWORD', 'The current password is wrong');
    }
    if (current === next) throw new ValidationError('PASSWORD_UNCHANGED', 'Choose a different password');
    await store.setPassword(user.id, await hashPassword(next));
    await store.audit(user.id, { action: 'auth.password_changed' });
    return this.claimsFor(store, (await store.load(user.id))!);
  }

  // ---------------------------------------------------------------- forgot / reset

  /** Always succeeds from the caller's point of view (no account enumeration). */
  async forgotPassword(email: string): Promise<void> {
    try {
      const hit = await this.directory.lookup(email);
      if (!hit || hit.type !== 'email') return;
      if (hit.principalType === 'platform_user') {
        await this.sendResetLink(this.stores.platformStore(), hit.userId, 'reset');
        return;
      }
      const tenantId = hit.tenantId!;
      await this.tenantDb.withTenant(tenantId, () => this.sendResetLink(this.stores.tenantSystem(tenantId, 'forgot password'), hit.userId, 'reset'));
    } catch (err) {
      this.logger.warn(`forgot-password not sent: ${(err as Error).message}`);
    }
  }

  /** Reset link for an account (forgot password, admin-triggered reset, new account "set your password"). */
  async sendResetLink(store: AccountStore, userId: number, purpose: 'reset' | 'welcome'): Promise<void> {
    const acct = await store.load(userId);
    if (!acct || !acct.active) return;
    const random = randomToken(32);
    await store.createReset(acct.id, sha256Hex(random), new Date(Date.now() + RESET_MINUTES * 60_000), currentContext()?.ip);
    const token = `${store.kind === 'platform' ? 'p' : String(store.tenantId)}.${random}`;
    const link = `${this.env.appBaseUrl}/reset-password?token=${encodeURIComponent(token)}`;
    await this.mail.send({
      to: acct.email,
      subject: purpose === 'welcome' ? 'Set your password' : 'Reset your password',
      text: `${purpose === 'welcome' ? 'An account was created for you' : 'A password reset was requested'} (username: ${acct.username}).\n` +
        `Open this link within ${RESET_MINUTES} minutes to set your password:\n${link}\n`,
    });
    await store.audit(acct.id, { action: purpose === 'welcome' ? 'auth.password_setup_sent' : 'auth.password_reset_requested' });
  }

  async resetPassword(token: string, next: string): Promise<void> {
    const m = /^(p|\d{1,10})\.([A-Za-z0-9_-]{20,100})$/.exec(token.trim());
    const invalid = () => new ValidationError('INVALID_RESET_TOKEN', 'This link is invalid or has expired');
    if (!m) throw invalid();
    const hash = sha256Hex(m[2]!);
    const run = async (store: AccountStore) => {
      const userId = await store.claimReset(hash);
      if (userId === null) throw invalid();
      const acct = await store.load(userId);
      if (!acct || !acct.active) throw invalid();
      this.setActor(store, acct);
      await store.setPassword(userId, await hashPassword(next));
      await store.audit(userId, { action: 'auth.password_reset' });
    };
    if (m[1] === 'p') return run(this.stores.platformStore());
    const tenantId = Number(m[1]);
    try {
      await this.tenantDb.withTenant(tenantId, () => run(this.stores.tenantSystem(tenantId, 'password reset')));
    } catch (err) {
      if (err instanceof TenantUnavailableError) throw invalid();
      throw err;
    }
  }

  // ---------------------------------------------------------------- helpers

  private async inTenant<T>(tenantId: number, fn: () => Promise<T>): Promise<T> {
    try {
      return await this.tenantDb.withTenant(tenantId, fn);
    } catch (err) {
      if (err instanceof TenantUnavailableError) throw new AuthError();
      throw err;
    }
  }

  private setActor(store: AccountStore, acct: Account): void {
    const ctx = currentContext();
    if (!ctx) return;
    ctx.actor = store.kind === 'platform'
      ? { type: 'user', platformUserId: acct.id, role: 'platform_owner' }
      : { type: 'user', userId: acct.id, role: acct.role, tenantId: store.tenantId!, ...(acct.resellerId ? { resellerId: acct.resellerId } : {}) };
  }
}
