// Global setup for the e2e suites (architecture §11): the real provisioning code creates esimtest_platform and
// two tenant databases (esimtest_t_1, esimtest_t_2), each with its own DML-only MySQL user.
import { parseEnv } from '../../src/config/env';
import { syncPermissions } from '../../src/platform/permissions-sync';
import { TenantMigrator } from '../../src/platform/migrations/tenant-migrator';
import { MysqlAdmin } from '../../src/platform/provisioning/mysql-admin';
import { ensurePlatformDatabase, migratePlatform } from '../../src/platform/provisioning/platform-setup';
import { provisionTenant } from '../../src/platform/provisioning/provisioner';
import { createPlatformClient } from '../../src/prisma/platform-prisma.service';
import { hashPassword } from '../../src/modules/auth/password';
import { ADMIN_PASSWORD, FRESH_USER, PLATFORM_OWNER, scriptEnv } from './e2e-env';
import { connect } from './mysql';

export default async function globalSetup(): Promise<void> {
  const env = parseEnv(scriptEnv(), 'script');
  const provisioner = env.db.provisionerUrl!;
  const conn = await connect().catch((err: Error) => {
    throw new Error(`MySQL is not reachable (${err.message}). Start it with: npm run db:up`);
  });
  try {
    const dbs = (await conn.query("SELECT SCHEMA_NAME AS n FROM information_schema.SCHEMATA WHERE SCHEMA_NAME LIKE 'esimtest\\_%'")) as Array<{ n: string }>;
    for (const { n } of dbs) if (/^esimtest_[a-z0-9_]+$/.test(n)) await conn.query(`DROP DATABASE \`${n}\``);
    const users = (await conn.query("SELECT User AS u, Host AS h FROM mysql.user WHERE User LIKE 'esimtest\\_%'")) as Array<{ u: string; h: string }>;
    for (const { u, h } of users) if (/^esimtest_[a-z0-9_]+$/.test(u)) await conn.query(`DROP USER '${u}'@'${h}'`);
  } finally {
    await conn.end();
  }

  const admin = await MysqlAdmin.connect(provisioner, undefined);
  const platform = createPlatformClient(env.db.platformUrl, 3, undefined);
  try {
    const migrator = new TenantMigrator(provisioner, undefined);
    const db = await ensurePlatformDatabase(admin, env.db.platformUrl);
    await migratePlatform(migrator.root, provisioner, db);
    await syncPermissions(platform);
    const deps = {
      db: platform, admin, migrator, tenantDbKeys: env.db.tenantDbKeys, tenantHost: env.db.tenantHost, tenantPort: env.db.tenantPort,
      tenantPrefix: env.db.tenantPrefix, tenantAppHost: '%', tlsCaFile: undefined, log: () => undefined,
    };
    for (const n of [1, 2]) {
      await provisionTenant(deps, {
        slug: `tenant-${n}`, name: `Tenant ${n}`, currency: 'EUR', adminUsername: `admin${n}`, adminEmail: `admin${n}@t${n}.test`, adminPassword: ADMIN_PASSWORD,
      });
    }
    // A second tenant-1 admin that still has to change its password (mustChangePassword tests), inserted the
    // way provisioning seeds an admin, and a platform owner (D14: only created when explicitly needed).
    const t1 = await connect('esimtest_t_1');
    try {
      const r = await t1.query(
        "INSERT INTO users (tenant_id, role, username, email, password_hash, must_change_password, updated_at) VALUES (1, 'admin', ?, ?, ?, 1, UTC_TIMESTAMP(3))",
        [FRESH_USER.username, FRESH_USER.email, await hashPassword(FRESH_USER.password)]);
      const userId = Number((r as { insertId: bigint | number }).insertId);
      await platform.loginIdentifier.createMany({ data: [
        { type: 'username', value: FRESH_USER.username, principalType: 'tenant_user', tenantId: 1, userId, status: 'active' },
        { type: 'email', value: FRESH_USER.email, principalType: 'tenant_user', tenantId: 1, userId, status: 'active' },
      ] });
    } finally {
      await t1.end();
    }
    const owner = await platform.platformUser.create({ data: {
      username: PLATFORM_OWNER.username, email: PLATFORM_OWNER.email, passwordHash: await hashPassword(PLATFORM_OWNER.password), mustChangePassword: false,
    } });
    await platform.loginIdentifier.createMany({ data: [
      { type: 'username', value: PLATFORM_OWNER.username, principalType: 'platform_user', userId: owner.id, status: 'active' },
      { type: 'email', value: PLATFORM_OWNER.email, principalType: 'platform_user', userId: owner.id, status: 'active' },
    ] });
  } finally {
    await platform.$disconnect();
    await admin.close();
  }
}
