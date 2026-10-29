// Connection isolation (architecture §11 table, §14.8): a tenant-1 user can never get a tenant-2 connection.
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { open } from '../../src/common/crypto/aes-gcm';
import { parseEnv } from '../../src/config/env';
import { PrismaClient } from '../../src/generated/tenant/client';
import { PlatformPrismaService } from '../../src/prisma/platform-prisma.service';
import { TenantGuardError } from '../../src/prisma/tenant-guard.extension';
import { TenantConnectionManager } from '../../src/prisma/tenant-connection-manager';
import { NoTenantLeaseError, TenantDb } from '../../src/prisma/tenant-db.service';
import { adminAgent, createApp, login, type Agent } from '../support/app';
import { E2E_ENV, PLATFORM_OWNER } from '../support/e2e-env';
import { connect, TEST_TLS } from '../support/mysql';

const API = '/api/v1';

describe('connection isolation', () => {
  let app: NestExpressApplication;
  let admin1: Agent;
  let admin2: Agent;
  let owner: Agent;

  async function tenantPassword(tenantId: number): Promise<{ user: string; password: string; db: string }> {
    const row = await app.get(PlatformPrismaService).client.tenantDatabase.findUniqueOrThrow({ where: { tenantId } });
    const env = parseEnv(E2E_ENV, 'api');
    const password = open(env.db.tenantDbKeys, {
      ciphertext: Buffer.from(row.passwordCiphertext), iv: Buffer.from(row.passwordIv), tag: Buffer.from(row.passwordTag), keyId: row.encKeyId,
    }).toString('utf8');
    return { user: row.dbUser, password, db: row.dbName };
  }

  beforeAll(async () => {
    app = await createApp();
    admin1 = await adminAgent(app, 1);
    admin2 = await adminAgent(app, 2);
    owner = await login(app, PLATFORM_OWNER.username, PLATFORM_OWNER.password);
  });
  afterAll(async () => app.close());

  it("tenant 1's MySQL user is refused by MySQL on tenant 2's database", async () => {
    const t1 = await tenantPassword(1);
    const conn = await connect(t1.db, { host: '127.0.0.1', port: 3306, user: t1.user, password: t1.password });
    try {
      await expect(conn.query('SELECT 1 FROM esimtest_t_2.users')).rejects.toMatchObject({ errno: 1142 });
      await expect(conn.query('DROP TRIGGER trg_audit_logs_no_update')).rejects.toMatchObject({ errno: 1142 });
    } finally {
      await conn.end();
    }
  });

  it('the registry cannot point tenant 2 at tenant 1\'s database (CHECK chk_tdb_names)', async () => {
    const platform = app.get(PlatformPrismaService).client;
    await expect(platform.tenantDatabase.update({ where: { tenantId: 2 }, data: { dbName: 'esimtest_t_1', dbUser: 'esimtest_t_1' } })).rejects.toThrow();
  });

  it('the tenant guard rejects another tenant ID; without it, the singleton FK does', async () => {
    const lease = await app.get(TenantConnectionManager).acquire(1);
    try {
      await expect(lease.client.user.findMany({ where: { tenantId: 2 } })).rejects.toBeInstanceOf(TenantGuardError);
      await expect(lease.client.setting.create({ data: { tenantId: 2, key: 'x', value: 1 } })).rejects.toBeInstanceOf(TenantGuardError);
      await expect(lease.client.setting.findMany({ where: {} as { tenantId: number } })).rejects.toBeInstanceOf(TenantGuardError);
    } finally {
      lease.release();
    }
    const t1 = await tenantPassword(1);
    const raw = new PrismaClient({ adapter: new PrismaMariaDb({ host: '127.0.0.1', port: 3306, user: t1.user, password: t1.password, database: t1.db, ssl: TEST_TLS }) });
    try {
      await expect(raw.setting.create({ data: { tenantId: 2, key: 'x', value: 1 } })).rejects.toThrow(/Foreign key|constraint/i);
    } finally {
      await raw.$disconnect();
    }
  });

  it('repositories get no client without a lease', () => {
    expect(() => app.get(TenantDb).client({ tenantId: 1 })).toThrow(NoTenantLeaseError);
  });

  it('a suspended tenant gets 401; reactivated, the same session works again', async () => {
    expect((await owner.patch(`${API}/platform/tenants/2`).send({ status: 'suspended' })).status).toBe(200);
    expect((await admin2.get(`${API}/auth/me`)).status).toBe(401);
    expect((await admin1.get(`${API}/auth/me`)).status).toBe(200);
    expect((await owner.patch(`${API}/platform/tenants/2`).send({ status: 'active' })).status).toBe(200);
    expect((await admin2.get(`${API}/auth/me`)).status).toBe(200);
  });

  it('a tenant whose schema failed gets 503 TENANT_MAINTENANCE; others are unaffected', async () => {
    const platform = app.get(PlatformPrismaService).client;
    await platform.tenantDatabase.update({ where: { tenantId: 2 }, data: { schemaStatus: 'failed' } });
    app.get(TenantConnectionManager).invalidate(2);
    try {
      const res = await admin2.get(`${API}/auth/me`);
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('TENANT_MAINTENANCE');
      expect((await admin1.get(`${API}/auth/me`)).status).toBe(200);
      expect((await owner.get(`/health`)).body.tenantsUnavailable).toBe(1);
    } finally {
      await platform.tenantDatabase.update({ where: { tenantId: 2 }, data: { schemaStatus: 'ok' } });
      app.get(TenantConnectionManager).invalidate(2);
    }
    expect((await admin2.get(`${API}/auth/me`)).status).toBe(200);
  });

  it('platform tokens are refused on tenant routes and tenant tokens on platform routes', async () => {
    expect((await owner.get(`${API}/users`)).status).toBe(403);
    expect((await owner.get(`${API}/settings`)).status).toBe(403);
    expect((await admin1.get(`${API}/platform/tenants`)).status).toBe(403);
    expect((await admin1.put(`${API}/platform/role-envelopes/admin`).send({ entries: [] })).status).toBe(403);
  });
});
