// Platform operations: directory repair (architecture §14.4), platform housekeeping (D40), the tenant
// migration runner's pre-flight and report (§14.5), and provisioning failure + abort (§14.6).
import type { NestExpressApplication } from '@nestjs/platform-express';
import { parseEnv } from '../../src/config/env';
import { DirectoryReconcileService } from '../../src/jobs/directory-reconcile.service';
import { PlatformHousekeepingService } from '../../src/jobs/platform-housekeeping.service';
import { runTenantMigrations } from '../../src/platform/migrations/migration-runner';
import { TenantMigrator } from '../../src/platform/migrations/tenant-migrator';
import { MysqlAdmin } from '../../src/platform/provisioning/mysql-admin';
import { abortTenant, provisionTenant, type ProvisionDeps } from '../../src/platform/provisioning/provisioner';
import { PlatformPrismaService } from '../../src/prisma/platform-prisma.service';
import { createApp, login, uid } from '../support/app';
import { scriptEnv } from '../support/e2e-env';
import { connect } from '../support/mysql';

describe('platform operations', () => {
  let app: NestExpressApplication;
  let admin: MysqlAdmin;
  let migrator: TenantMigrator;
  const env = parseEnv(scriptEnv(), 'script');

  beforeAll(async () => {
    app = await createApp();
    admin = await MysqlAdmin.connect(env.db.provisionerUrl!, undefined);
    migrator = new TenantMigrator(env.db.provisionerUrl!, undefined);
  });
  afterAll(async () => {
    await admin.close();
    await app.close();
  });

  const platform = () => app.get(PlatformPrismaService).client;

  describe('directoryReconcile', () => {
    it('confirms stale reservations the tenant has and deletes the rest', async () => {
      const name = `orphan.${uid()}`;
      const t1 = await connect('esimtest_t_1');
      let userId: number;
      try {
        const r = await t1.query(
          "INSERT INTO users (tenant_id, role, username, email, password_hash, updated_at) VALUES (1, 'admin', ?, ?, 'x', UTC_TIMESTAMP(3))",
          [name, `${name}@t1.test`]);
        userId = Number((r as { insertId: bigint }).insertId);
      } finally {
        await t1.end();
      }
      const old = new Date(Date.now() - 20 * 60_000);
      await platform().loginIdentifier.createMany({ data: [
        { type: 'username', value: name, principalType: 'tenant_user', tenantId: 1, status: 'reserved', reservedAt: old },
        { type: 'username', value: `ghost.${uid()}`, principalType: 'tenant_user', tenantId: 1, status: 'reserved', reservedAt: old },
        { type: 'username', value: `fresh.${uid()}`, principalType: 'tenant_user', tenantId: 1, status: 'reserved' },
      ] });
      const stats = await app.get(DirectoryReconcileService).stale();
      expect(stats).toMatchObject({ confirmed: 1, deleted: 1, failedTenants: 0 });
      expect(await platform().loginIdentifier.findFirst({ where: { type: 'username', value: name } })).toMatchObject({ status: 'active', userId });
      expect(await platform().loginIdentifier.count({ where: { value: { startsWith: 'fresh.' }, status: 'reserved' } })).toBe(1);
    });

    it('the daily full pass restores missing entries from the tenant databases', async () => {
      await platform().loginIdentifier.deleteMany({ where: { type: 'email', value: 'admin2@t2.test' } });
      const stats = await app.get(DirectoryReconcileService).full();
      expect(stats.added).toBeGreaterThanOrEqual(1);
      expect(stats.failedTenants).toBe(0);
      expect(await platform().loginIdentifier.findFirst({ where: { type: 'email', value: 'admin2@t2.test' } })).toMatchObject({ status: 'active', tenantId: 2 });
    });
  });

  it('platformHousekeeping deletes only used or expired challenges and resets', async () => {
    const past = new Date(Date.now() - 60_000);
    const future = new Date(Date.now() + 600_000);
    await platform().authChallenge.createMany({ data: [
      { purpose: 'mfa_login', challengeHash: `a${uid()}`.padEnd(64, '0'), expiresAt: past },
      { purpose: 'mfa_login', challengeHash: `b${uid()}`.padEnd(64, '0'), expiresAt: future },
    ] });
    const stats = await app.get(PlatformHousekeepingService).run();
    expect(stats.authChallenges).toBeGreaterThanOrEqual(1);
    expect(await platform().authChallenge.count({ where: { expiresAt: { gt: new Date() }, usedAt: null } })).toBeGreaterThanOrEqual(1);
  });

  describe('migrate:tenants', () => {
    it('reports every tenant up to date', async () => {
      const report = await runTenantMigrations(platform(), migrator, { startedBy: 'test' });
      expect(report.status).toBe('succeeded');
      expect(report.lines.map((l) => [l.tenantId, l.outcome])).toEqual([[1, 'up_to_date'], [2, 'up_to_date']]);
    });

    it('aborts in pre-flight, changing nothing, when one tenant has an unexpected history', async () => {
      const t2 = await connect('esimtest_t_2');
      try {
        await t2.query("INSERT INTO _prisma_migrations (id, checksum, migration_name, finished_at, applied_steps_count) VALUES ('x', 'x', '29990101000000_unknown', UTC_TIMESTAMP(3), 1)");
        const report = await runTenantMigrations(platform(), migrator, { startedBy: 'test' });
        expect(report.status).toBe('aborted');
        expect(report.lines.find((l) => l.tenantId === 2)?.error).toMatch(/unexpected history/);
        expect(await platform().tenantDatabase.count({ where: { schemaStatus: { not: 'ok' } } })).toBe(0);
        const run = await platform().tenantMigrationRun.findUniqueOrThrow({ where: { id: report.runId! }, include: { results: true } });
        expect(run.status).toBe('aborted');
        expect(run.results.every((r) => r.outcome === 'not_attempted')).toBe(true);
      } finally {
        await t2.query("DELETE FROM _prisma_migrations WHERE id = 'x'");
        await t2.end();
      }
    });
  });

  it('a failed provisioning keeps its state for resume or abort; abort removes everything', async () => {
    const deps: ProvisionDeps = {
      db: platform(), admin, migrator, tenantDbKeys: env.db.tenantDbKeys, tenantHost: env.db.tenantHost, tenantPort: env.db.tenantPort,
      tenantPrefix: env.db.tenantPrefix, tenantAppHost: '%', tlsCaFile: undefined, log: () => undefined,
    };
    await expect(provisionTenant(deps, { slug: `dup-${uid()}`, name: 'Dup', currency: 'EUR', adminUsername: 'admin1', adminEmail: `d.${uid()}@x.test` }))
      .rejects.toMatchObject({ code: 'USERNAME_TAKEN' });
    const failed = await platform().tenant.findFirstOrThrow({ where: { status: 'provisioning_failed' }, orderBy: { id: 'desc' } });
    expect(failed.provisioningStep).toBe('registered');
    await abortTenant(deps, failed.id);
    expect(await platform().tenant.findUnique({ where: { id: failed.id } })).toBeNull();
    await expect(abortTenant(deps, 1)).rejects.toThrow(/can't be aborted/);
    await login(app, 'owner', 'Owner-pass-0004'); // platform still healthy
  });
});
