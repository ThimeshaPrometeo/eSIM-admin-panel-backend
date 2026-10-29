// One interface over the two places accounts live (D22): a tenant database (admin, staff, reseller, assistant)
// and the platform database (platform_owner). Login, password, 2FA and reset logic is written once against it.
// Every balance-like change here (lockout counters, one-time codes, reset tokens) is a conditional update (D42).
import type { Scope } from '../../common/scope/scope.types';
import type { AuditService } from '../../common/audit/audit.service';
import type { PlatformAuditService } from '../../platform/platform-audit.service';
import type { PlatformPrismaService } from '../../prisma/platform-prisma.service';
import type { TenantDb } from '../../prisma/tenant-db.service';

export const LOCK_THRESHOLD = 10; // consecutive failures before a temporary lock (assumption, Phase 1 summary)
export const LOCK_MINUTES = 15;

export interface Account {
  id: number;
  username: string;
  email: string;
  passwordHash: string;
  active: boolean;
  tokenVersion: number;
  mustChangePassword: boolean;
  lockedUntil: Date | null;
  twoFactorEnabled: boolean;
  twoFactorSecret: Uint8Array | null;
  mfaEnrolledAt: Date | null;
  role: string;
  resellerId: number | null;
  resellerActive: boolean;
}

export interface AccountAudit {
  action: string;
  after?: unknown;
}

export interface AccountStore {
  readonly kind: 'tenant' | 'platform';
  readonly tenantId: number | null;
  load(id: number): Promise<Account | null>;
  recordFailure(id: number): Promise<void>;
  recordSuccess(id: number): Promise<void>;
  setPassword(id: number, hash: string): Promise<void>;
  bumpTokenVersion(id: number): Promise<void>;
  setTotp(id: number, secret: Uint8Array | null, enabled: boolean): Promise<void>;
  replaceRecoveryCodes(id: number, hashes: string[]): Promise<void>;
  useRecoveryCode(id: number, hash: string): Promise<boolean>;
  createReset(id: number, tokenHash: string, expiresAt: Date, ip: string | undefined): Promise<void>;
  claimReset(tokenHash: string): Promise<number | null>;
  audit(subjectId: number, entry: AccountAudit): Promise<void>;
}

function lockUntil(): Date {
  return new Date(Date.now() + LOCK_MINUTES * 60_000);
}

export class TenantAccountStore implements AccountStore {
  readonly kind = 'tenant' as const;

  constructor(
    readonly tenantId: number,
    private readonly scope: Scope,
    private readonly tenantDb: TenantDb,
    private readonly auditService: AuditService,
  ) {}

  private get db() {
    return this.tenantDb.client(this.scope);
  }

  async load(id: number): Promise<Account | null> {
    const u = await this.db.user.findFirst({ where: { id, tenantId: this.tenantId }, include: { reseller: { select: { status: true } } } });
    if (!u) return null;
    return {
      id: u.id, username: u.username, email: u.email, passwordHash: u.passwordHash, active: u.status === 'active',
      tokenVersion: u.tokenVersion, mustChangePassword: u.mustChangePassword, lockedUntil: u.lockedUntil,
      twoFactorEnabled: u.twoFactorEnabled, twoFactorSecret: u.twoFactorSecret, mfaEnrolledAt: u.mfaEnrolledAt,
      role: u.role, resellerId: u.resellerId, resellerActive: u.reseller ? u.reseller.status === 'active' : true,
    };
  }

  async recordFailure(id: number): Promise<void> {
    const where = { id, tenantId: this.tenantId };
    await this.db.user.updateMany({ where, data: { failedLoginCount: { increment: 1 } } });
    await this.db.user.updateMany({ where: { ...where, failedLoginCount: { gte: LOCK_THRESHOLD } }, data: { lockedUntil: lockUntil(), failedLoginCount: 0 } });
  }

  async recordSuccess(id: number): Promise<void> {
    await this.db.user.updateMany({ where: { id, tenantId: this.tenantId }, data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() } });
  }

  async setPassword(id: number, hash: string): Promise<void> {
    await this.db.user.updateMany({
      where: { id, tenantId: this.tenantId },
      data: { passwordHash: hash, mustChangePassword: false, tokenVersion: { increment: 1 }, failedLoginCount: 0, lockedUntil: null },
    });
  }

  async bumpTokenVersion(id: number): Promise<void> {
    await this.db.user.updateMany({ where: { id, tenantId: this.tenantId }, data: { tokenVersion: { increment: 1 } } });
  }

  async setTotp(id: number, secret: Uint8Array | null, enabled: boolean): Promise<void> {
    await this.db.user.updateMany({
      where: { id, tenantId: this.tenantId },
      data: {
        twoFactorSecret: secret ? Buffer.from(secret) : null, twoFactorEnabled: enabled,
        ...(enabled ? { mfaEnrolledAt: new Date() } : secret ? {} : { mfaEnrolledAt: null }),
      },
    });
  }

  async replaceRecoveryCodes(id: number, hashes: string[]): Promise<void> {
    await this.tenantDb.runInTx(this.scope, async (tx) => {
      await tx.mfaRecoveryCode.deleteMany({ where: { tenantId: this.tenantId, userId: id } });
      if (hashes.length) {
        await tx.mfaRecoveryCode.createMany({ data: hashes.map((codeHash) => ({ tenantId: this.tenantId, userId: id, codeHash })) });
      }
    });
  }

  async useRecoveryCode(id: number, hash: string): Promise<boolean> {
    const { count } = await this.db.mfaRecoveryCode.updateMany({
      where: { tenantId: this.tenantId, userId: id, codeHash: hash, usedAt: null }, data: { usedAt: new Date() },
    });
    return count === 1;
  }

  async createReset(id: number, tokenHash: string, expiresAt: Date, ip: string | undefined): Promise<void> {
    await this.db.passwordReset.create({ data: { tenantId: this.tenantId, userId: id, tokenHash, expiresAt, requestedIp: ip?.slice(0, 45) ?? null } });
  }

  async claimReset(tokenHash: string): Promise<number | null> {
    const row = await this.db.passwordReset.findFirst({ where: { tenantId: this.tenantId, tokenHash } });
    if (!row || row.usedAt || row.expiresAt < new Date()) return null;
    const { count } = await this.db.passwordReset.updateMany({
      where: { id: row.id, tenantId: this.tenantId, usedAt: null }, data: { usedAt: new Date() },
    });
    return count === 1 ? row.userId : null;
  }

  async audit(subjectId: number, entry: AccountAudit): Promise<void> {
    await this.auditService.record(this.scope, { action: entry.action, entityType: 'user', entityId: subjectId, after: entry.after });
  }
}

export class PlatformAccountStore implements AccountStore {
  readonly kind = 'platform' as const;
  readonly tenantId = null;

  constructor(private readonly platform: PlatformPrismaService, private readonly platformAudit: PlatformAuditService) {}

  private get db() {
    return this.platform.client;
  }

  async load(id: number): Promise<Account | null> {
    const u = await this.db.platformUser.findUnique({ where: { id } });
    if (!u) return null;
    return {
      id: u.id, username: u.username, email: u.email, passwordHash: u.passwordHash, active: u.status === 'active',
      tokenVersion: u.tokenVersion, mustChangePassword: u.mustChangePassword, lockedUntil: u.lockedUntil,
      twoFactorEnabled: u.twoFactorEnabled, twoFactorSecret: u.twoFactorSecret, mfaEnrolledAt: u.mfaEnrolledAt,
      role: 'platform_owner', resellerId: null, resellerActive: true,
    };
  }

  async recordFailure(id: number): Promise<void> {
    await this.db.platformUser.updateMany({ where: { id }, data: { failedLoginCount: { increment: 1 } } });
    await this.db.platformUser.updateMany({ where: { id, failedLoginCount: { gte: LOCK_THRESHOLD } }, data: { lockedUntil: lockUntil(), failedLoginCount: 0 } });
  }

  async recordSuccess(id: number): Promise<void> {
    await this.db.platformUser.updateMany({ where: { id }, data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() } });
  }

  async setPassword(id: number, hash: string): Promise<void> {
    await this.db.platformUser.updateMany({
      where: { id }, data: { passwordHash: hash, mustChangePassword: false, tokenVersion: { increment: 1 }, failedLoginCount: 0, lockedUntil: null },
    });
  }

  async bumpTokenVersion(id: number): Promise<void> {
    await this.db.platformUser.updateMany({ where: { id }, data: { tokenVersion: { increment: 1 } } });
  }

  async setTotp(id: number, secret: Uint8Array | null, enabled: boolean): Promise<void> {
    await this.db.platformUser.updateMany({
      where: { id },
      data: {
        twoFactorSecret: secret ? Buffer.from(secret) : null, twoFactorEnabled: enabled,
        ...(enabled ? { mfaEnrolledAt: new Date() } : secret ? {} : { mfaEnrolledAt: null }),
      },
    });
  }

  async replaceRecoveryCodes(id: number, hashes: string[]): Promise<void> {
    await this.db.$transaction(async (tx) => {
      await tx.platformMfaRecoveryCode.deleteMany({ where: { platformUserId: id } });
      if (hashes.length) await tx.platformMfaRecoveryCode.createMany({ data: hashes.map((codeHash) => ({ platformUserId: id, codeHash })) });
    });
  }

  async useRecoveryCode(id: number, hash: string): Promise<boolean> {
    const { count } = await this.db.platformMfaRecoveryCode.updateMany({
      where: { platformUserId: id, codeHash: hash, usedAt: null }, data: { usedAt: new Date() },
    });
    return count === 1;
  }

  async createReset(id: number, tokenHash: string, expiresAt: Date, ip: string | undefined): Promise<void> {
    await this.db.platformPasswordReset.create({ data: { platformUserId: id, tokenHash, expiresAt, requestedIp: ip?.slice(0, 45) ?? null } });
  }

  async claimReset(tokenHash: string): Promise<number | null> {
    const row = await this.db.platformPasswordReset.findUnique({ where: { tokenHash } });
    if (!row || row.usedAt || row.expiresAt < new Date()) return null;
    const { count } = await this.db.platformPasswordReset.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
    return count === 1 ? row.platformUserId : null;
  }

  async audit(subjectId: number, entry: AccountAudit): Promise<void> {
    await this.platformAudit.record({
      actorType: 'platform_user', actorUserId: subjectId, action: entry.action, entityType: 'platform_user', entityId: subjectId, after: entry.after,
    });
  }
}
