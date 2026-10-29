// npm run tenant:provision (architecture §14.6). Each step is idempotent and recorded in
// tenants.provisioning_step, so a failed run can be resumed; a never-activated tenant can be aborted.
// Note: the tenant row is inserted before the admin's names are reserved, because a reservation for a tenant
// user must carry its tenant ID (CHECK chk_li_principal). A name conflict fails the run at step "reserved".
import { randomBytes } from 'node:crypto';
import type { KeyRing } from '../../config/env';
import { PERMISSION_CATALOGUE } from '../../config/permission-catalogue';
import { open, seal } from '../../common/crypto/aes-gcm';
import type { PrismaClient } from '../../generated/platform/client';
import { mysqlTls } from '../../prisma/db-tls';
import { createTenantClient } from '../../prisma/tenant-client';
import { hashPassword } from '../../modules/auth/password';
import { LoginDirectoryService } from '../login-directory.service';
import type { PlatformAccess } from '../platform-access';
import { withPlatformLock } from '../platform-lock';
import { MIGRATE_LOCK } from '../migrations/migration-runner';
import type { TenantMigrator } from '../migrations/tenant-migrator';
import type { MysqlAdmin } from './mysql-admin';

export interface ProvisionInput {
  slug: string;
  name: string;
  currency: string;
  timezone?: string;
  adminUsername: string;
  adminEmail: string;
  adminPassword?: string; // tests and local setup only; otherwise a one-time password is generated
  features?: string[]; // default: every catalogue module flagged defaultForAllTenants, at manage
}

export interface ProvisionDeps {
  db: PrismaClient;
  admin: MysqlAdmin;
  migrator: TenantMigrator;
  tenantDbKeys: KeyRing;
  tenantHost: string;
  tenantPort: number;
  tenantPrefix: string;
  tenantAppHost: string;
  tlsCaFile: string | undefined;
  log: (line: string) => void;
}

export interface ProvisionResult {
  tenantId: number;
  adminUsername: string;
  oneTimePassword: string | null;
}

const STEPS = ['registered', 'reserved', 'database', 'migrated', 'seeded', 'features', 'active'] as const;
type Step = (typeof STEPS)[number];

function done(current: string | null, step: Step): boolean {
  return current !== null && STEPS.indexOf(current as Step) >= STEPS.indexOf(step);
}

function directoryFor(db: PrismaClient): LoginDirectoryService {
  return new LoginDirectoryService({ crossTenant: () => db } as unknown as PlatformAccess);
}

function validate(i: ProvisionInput): void {
  const problems: string[] = [];
  if (!/^[a-z0-9][a-z0-9-]{1,59}$/.test(i.slug)) problems.push('slug: 2-60 characters a-z 0-9 -');
  if (i.name.trim().length < 2) problems.push('name is required');
  if (!/^[A-Z]{3}$/.test(i.currency)) problems.push('currency: ISO code like EUR');
  if (!/^[a-z0-9][a-z0-9._-]{2,59}$/.test(i.adminUsername)) problems.push('admin username: 3-60 characters a-z 0-9 . _ -');
  if (!/^[^@\s]+@[^@\s]+$/.test(i.adminEmail)) problems.push('admin email is invalid');
  if (problems.length) throw new Error(`Invalid input: ${problems.join('; ')}`);
}

export async function provisionTenant(deps: ProvisionDeps, input: ProvisionInput): Promise<ProvisionResult> {
  validate(input);
  return withPlatformLock(deps.db, MIGRATE_LOCK, 600, async () => {
    const tenant = await deps.db.tenant.create({
      data: { slug: input.slug, name: input.name, currency: input.currency, timezone: input.timezone ?? 'UTC', status: 'provisioning', provisioningStep: 'registered' },
    });
    deps.log(`Tenant ${tenant.id} registered`);
    return runSteps(deps, tenant.id, input);
  });
}

export async function resumeTenant(deps: ProvisionDeps, tenantId: number, input: Pick<ProvisionInput, 'adminUsername' | 'adminEmail' | 'adminPassword' | 'features'>): Promise<ProvisionResult> {
  return withPlatformLock(deps.db, MIGRATE_LOCK, 600, async () => {
    const t = await deps.db.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    if (t.status !== 'provisioning' && t.status !== 'provisioning_failed') throw new Error(`Tenant ${tenantId} is ${t.status}; nothing to resume`);
    return runSteps(deps, tenantId, { slug: t.slug, name: t.name, currency: t.currency, timezone: t.timezone, ...input });
  });
}

async function runSteps(deps: ProvisionDeps, tenantId: number, input: ProvisionInput): Promise<ProvisionResult> {
  const { db, log } = deps;
  const dbName = `${deps.tenantPrefix}${tenantId}`;
  const directory = directoryFor(db);
  let oneTimePassword: string | null = null;
  const mark = (step: Step) => db.tenant.update({ where: { id: tenantId }, data: { provisioningStep: step, provisioningError: null, status: 'provisioning' } });
  try {
    let t = await db.tenant.findUniqueOrThrow({ where: { id: tenantId } });

    if (!done(t.provisioningStep, 'reserved')) {
      const existing = await db.loginIdentifier.count({ where: { tenantId, status: 'reserved' } });
      if (existing === 0) {
        await directory.reserve({ type: 'tenant_user', tenantId }, [
          { type: 'username', value: input.adminUsername }, { type: 'email', value: input.adminEmail },
        ]);
      }
      t = await mark('reserved');
    }

    if (!done(t.provisioningStep, 'database')) {
      const password = randomBytes(32).toString('hex');
      await deps.admin.createDatabase(dbName, 'tenant');
      await deps.admin.ensureDmlUser(dbName, deps.tenantAppHost, password, dbName, 'tenant');
      const sealed = seal(deps.tenantDbKeys, password);
      const data = {
        host: deps.tenantHost, port: deps.tenantPort, dbName, dbUser: dbName, passwordCiphertext: new Uint8Array(sealed.ciphertext),
        passwordIv: new Uint8Array(sealed.iv), passwordTag: new Uint8Array(sealed.tag), encKeyId: sealed.keyId, schemaStatus: 'migrating' as const,
      };
      await db.tenantDatabase.upsert({ where: { tenantId }, create: { tenantId, ...data }, update: data });
      t = await mark('database');
      log(`Tenant ${tenantId}: database ${dbName} and its DML-only user created`);
    }

    if (!done(t.provisioningStep, 'migrated')) {
      const { applied } = await deps.migrator.deploy(dbName);
      await db.tenantDatabase.update({ where: { tenantId }, data: { schemaVersion: deps.migrator.target(), schemaStatus: 'ok', lastMigratedAt: new Date() } });
      t = await mark('migrated');
      log(`Tenant ${tenantId}: migrations applied (${applied.length})`);
    }

    if (!done(t.provisioningStep, 'seeded')) {
      oneTimePassword = await seedThroughRuntimeClient(deps, tenantId, input);
      t = await mark('seeded');
      log(`Tenant ${tenantId}: seeded through its own runtime user`);
    }

    if (!done(t.provisioningStep, 'features')) {
      const modules = PERMISSION_CATALOGUE.filter((m) => (input.features ? input.features.includes(m.key) : m.defaultForAllTenants)).map((m) => m.key);
      await db.$transaction([
        db.tenantFeature.deleteMany({ where: { tenantId } }),
        db.tenantFeature.createMany({ data: modules.map((moduleKey) => ({ tenantId, moduleKey, maxLevel: 'manage' as const })) }),
        db.tenant.update({ where: { id: tenantId }, data: { featuresVersion: { increment: 1 } } }),
      ]);
      t = await mark('features');
    }

    // Confirm the admin's names with the tenant-local user ID, then activate.
    const reserved = await db.loginIdentifier.findMany({ where: { tenantId, status: 'reserved' }, select: { id: true } });
    const adminId = await adminUserId(deps, tenantId, input.adminUsername);
    await directory.confirm(reserved.map((r) => r.id), adminId);
    await db.tenant.update({ where: { id: tenantId }, data: { status: 'active', activatedAt: new Date(), provisioningStep: 'active', provisioningError: null } });
    await db.platformAuditLog.create({ data: { actorType: 'script', tenantId, action: 'tenant.provisioned', entityType: 'tenant', entityId: String(tenantId), afterJson: { slug: input.slug, dbName } } });
    log(`Tenant ${tenantId}: active`);
    return { tenantId, adminUsername: input.adminUsername, oneTimePassword };
  } catch (err) {
    await db.tenant.update({ where: { id: tenantId }, data: { status: 'provisioning_failed', provisioningError: (err as Error).message.slice(0, 1000) } });
    throw err;
  }
}

async function runtimeClient(deps: ProvisionDeps, tenantId: number) {
  const row = await deps.db.tenantDatabase.findUniqueOrThrow({ where: { tenantId } });
  const password = open(deps.tenantDbKeys, { ciphertext: Buffer.from(row.passwordCiphertext), iv: Buffer.from(row.passwordIv), tag: Buffer.from(row.passwordTag), keyId: row.encKeyId }).toString('utf8');
  return createTenantClient(tenantId, { host: row.host, port: row.port, user: row.dbUser, password, database: row.dbName, poolSize: 2, tls: mysqlTls(deps.tlsCaFile) });
}

/** Seeds with the tenant's own DML-only user, which also proves its grants work (§14.6 step 6). */
async function seedThroughRuntimeClient(deps: ProvisionDeps, tenantId: number, input: ProvisionInput): Promise<string | null> {
  const client = await runtimeClient(deps, tenantId);
  try {
    const t = await deps.db.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    const row = await client.tenant.findFirst();
    if (!row) await client.tenant.create({ data: { id: tenantId, name: t.name, currency: t.currency, timezone: t.timezone } });
    const existing = await client.user.findFirst({ where: { tenantId, username: input.adminUsername } });
    if (existing) return null;
    const oneTime = input.adminPassword ?? randomBytes(12).toString('base64url');
    const admin = await client.user.create({
      data: { tenantId, role: 'admin', username: input.adminUsername, email: input.adminEmail.toLowerCase(), passwordHash: await hashPassword(oneTime), mustChangePassword: true },
    });
    await client.auditLog.create({ data: { tenantId, actorType: 'system', action: 'tenant.seeded', entityType: 'user', entityId: String(admin.id), afterJson: { username: admin.username, role: 'admin' } } });
    return input.adminPassword ? null : oneTime;
  } finally {
    await client.$disconnect();
  }
}

async function adminUserId(deps: ProvisionDeps, tenantId: number, username: string): Promise<number> {
  const client = await runtimeClient(deps, tenantId);
  try {
    return (await client.user.findFirstOrThrow({ where: { tenantId, username }, select: { id: true } })).id;
  } finally {
    await client.$disconnect();
  }
}

/** Never-activated tenants only: drop the database and user, release the names, remove the registry rows. */
export async function abortTenant(deps: ProvisionDeps, tenantId: number): Promise<void> {
  const t = await deps.db.tenant.findUniqueOrThrow({ where: { id: tenantId } });
  if (t.activatedAt || (t.status !== 'provisioning' && t.status !== 'provisioning_failed')) {
    throw new Error(`Tenant ${tenantId} was activated or is ${t.status}: it can't be aborted`);
  }
  await deps.admin.dropTenant(`${deps.tenantPrefix}${tenantId}`, deps.tenantAppHost);
  await deps.db.$transaction([
    deps.db.loginIdentifier.deleteMany({ where: { tenantId } }),
    deps.db.tenantFeature.deleteMany({ where: { tenantId } }),
    deps.db.tenantMigrationResult.deleteMany({ where: { tenantId } }),
    deps.db.tenantDatabase.deleteMany({ where: { tenantId } }),
    deps.db.tenant.delete({ where: { id: tenantId } }),
  ]);
  await deps.db.platformAuditLog.create({ data: { actorType: 'script', tenantId, action: 'tenant.provisioning_aborted', entityType: 'tenant', entityId: String(tenantId) } });
}
