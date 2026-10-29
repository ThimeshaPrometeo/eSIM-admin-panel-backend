// Phase 1 verification on MySQL 8.0 in Docker (D43, D89; open-questions §7): the real migrations, every CHECK
// and trigger of all phases, the runtime raw queries, Prisma upsert locking, grants and several Prisma clients
// in one process. The parallel wallet test is in wallet-concurrency.db-spec.ts.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { Connection } from 'mariadb';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaClient as FullClient } from '../generated/tenant-full/client';
import { PrismaClient as TenantClient } from '../../src/generated/tenant/client';
import {
  connect, dropDatabase, execScript, parseMysqlUrl, prisma, provisionerUrl, recreateDatabase, ROOT, TEST_TLS, urlFor,
} from '../support/mysql';
import {
  ER_CHECK_VIOLATED, ER_DBACCESS_DENIED, ER_DUP_ENTRY, ER_NO_REFERENCED_ROW, ER_SIGNAL, ER_TABLEACCESS_DENIED,
  insertRow, sqlErrno,
} from '../support/sql-rows';

jest.setTimeout(120_000);

const admin = parseMysqlUrl(provisionerUrl());
const DB = {
  platform: 'esimverify_platform',
  t1: 'esimverify_t_1',
  t2: 'esimverify_t_2',
  full: 'esimverify_full',
};

function adapter(database: string, address = admin, connectionLimit = 5) {
  return new PrismaMariaDb({ ...address, database, connectionLimit, ssl: TEST_TLS });
}

function rawSql(file: string): string {
  return fs.readFileSync(path.join(ROOT, 'prisma', file), 'utf8');
}

async function withConn<T>(database: string, fn: (c: Connection) => Promise<T>): Promise<T> {
  const conn = await connect(database);
  try {
    return await fn(conn);
  } finally {
    await conn.end();
  }
}

beforeAll(async () => {
  for (const name of Object.values(DB)) await recreateDatabase(name);
});

afterAll(async () => {
  for (const name of Object.values(DB)) await dropDatabase(name);
});

describe('server settings', () => {
  it('is MySQL 8.0.16+ with UTC and the trigger flag (D38, D89)', async () => {
    await withConn(DB.platform, async (c) => {
      const [row] = await c.query(
        'SELECT VERSION() AS v, @@global.time_zone AS gtz, @@session.time_zone AS stz, @@log_bin_trust_function_creators AS trust',
      );
      const [major, minor, patch] = String(row.v).split('.').map((n: string) => parseInt(n, 10));
      expect(major).toBe(8);
      expect((minor ?? 0) > 0 || (patch ?? 0) >= 16).toBe(true);
      expect(row.gtz).toBe('+00:00');
      expect(row.stz).toBe('+00:00');
      expect(Number(row.trust)).toBe(1);
    });
  });
});

describe('real migrations through Prisma Migrate (URL in the child environment)', () => {
  it('applies platform_init, including CHECKs and triggers', () => {
    const r = prisma(['migrate', 'deploy', '--config', 'prisma/platform/prisma.config.ts'], {
      PLATFORM_MIGRATE_URL: urlFor(admin, DB.platform),
    });
    expect(r.output).toContain('successfully applied');
    expect(r.status).toBe(0);
  });

  it.each([DB.t1, DB.t2])('applies phase1_core to %s, BEGIN ... END triggers included', (db) => {
    const r = prisma(['migrate', 'deploy', '--config', 'prisma/tenant/prisma.config.ts'], {
      TENANT_MIGRATE_URL: urlFor(admin, db),
    });
    expect(r.output).toContain('successfully applied');
    expect(r.status).toBe(0);
  });

  it('created every trigger', async () => {
    const triggers = await withConn(DB.platform, (c) => c.query(
      `SELECT TRIGGER_SCHEMA AS s, TRIGGER_NAME AS n FROM information_schema.TRIGGERS
        WHERE TRIGGER_SCHEMA IN (?, ?) ORDER BY 1, 2`, [DB.platform, DB.t1]));
    expect(triggers.map((t: { s: string; n: string }) => `${t.s}.${t.n}`)).toEqual([
      `${DB.platform}.trg_platform_audit_no_delete`,
      `${DB.platform}.trg_platform_audit_no_update`,
      `${DB.t1}.trg_audit_logs_no_delete`,
      `${DB.t1}.trg_audit_logs_no_update`,
      `${DB.t1}.trg_tenant_id_fixed`,
    ]);
  });
});

describe('phase1_core constraints (tenant database)', () => {
  let c: Connection;
  beforeAll(async () => {
    c = await connect(DB.t1);
    await insertRow(c, 'tenant', { id: 1, singleton: 1, name: 'Tenant one' });
  });
  afterAll(async () => c.end());

  it('allows exactly one tenant row', async () => {
    expect(await sqlErrno(insertRow(c, 'tenant', { id: 2, singleton: 1, name: 'Second' }))).toBe(ER_DUP_ENTRY);
    expect(await sqlErrno(insertRow(c, 'tenant', { id: 3, singleton: 0, name: 'Third' }))).toBe(ER_CHECK_VIOLATED);
  });

  it('never changes the tenant ID, but other columns can change', async () => {
    expect(await sqlErrno(c.query('UPDATE tenant SET id = 5 WHERE id = 1'))).toBe(ER_SIGNAL);
    await c.query("UPDATE tenant SET name = 'Renamed', updated_at = UTC_TIMESTAMP(3) WHERE id = 1");
  });

  it('rejects rows carrying another tenant ID (singleton FK)', async () => {
    expect(await sqlErrno(insertRow(c, 'settings', { tenant_id: 2, key: 'k' }))).toBe(ER_NO_REFERENCED_ROW);
  });

  it('keeps audit_logs append-only', async () => {
    const id = await insertRow(c, 'audit_logs', { tenant_id: 1, actor_type: 'system', action: 'x', entity_type: 'y' });
    expect(await sqlErrno(c.query('UPDATE audit_logs SET action = ? WHERE id = ?', ['z', id]))).toBe(ER_SIGNAL);
    expect(await sqlErrno(c.query('DELETE FROM audit_logs WHERE id = ?', [id]))).toBe(ER_SIGNAL);
  });

  it('links reseller and assistant users to a reseller, and only them', async () => {
    const reseller = await insertRow(c, 'reseller_profiles', { tenant_id: 1, company_name: 'R', markup_percent: '10' });
    const user = (role: string, extra: Record<string, unknown> = {}) => insertRow(c, 'users', {
      tenant_id: 1, role, username: `u${randomBytes(4).toString('hex')}`, email: `${randomBytes(4).toString('hex')}@x.test`, ...extra,
    });
    expect(await sqlErrno(user('reseller'))).toBe(ER_CHECK_VIOLATED);
    expect(await sqlErrno(user('assistant'))).toBe(ER_CHECK_VIOLATED);
    expect(await sqlErrno(user('admin', { reseller_id: reseller }))).toBe(ER_CHECK_VIOLATED);
    await user('reseller', { reseller_id: reseller });
    expect(await sqlErrno(user('staff'))).toBe(ER_CHECK_VIOLATED);
    const role = await insertRow(c, 'staff_roles', { tenant_id: 1, name: 'Support' });
    await user('staff', { staff_role_id: role });
  });

  it('requires view whenever manage is granted', async () => {
    const role = await insertRow(c, 'staff_roles', { tenant_id: 1, name: 'Ops' });
    expect(await sqlErrno(insertRow(c, 'staff_role_permissions', {
      tenant_id: 1, staff_role_id: role, module: 'esims', can_view: 0, can_manage: 1,
    }))).toBe(ER_CHECK_VIOLATED);
    const reseller = await insertRow(c, 'reseller_profiles', { tenant_id: 1, company_name: 'R2', markup_percent: '5' });
    const assistant = await insertRow(c, 'users', {
      tenant_id: 1, role: 'assistant', username: 'asst1', email: 'asst1@x.test', reseller_id: reseller,
    });
    expect(await sqlErrno(insertRow(c, 'user_permissions', {
      tenant_id: 1, user_id: assistant, module: 'esims', can_view: 0, can_manage: 1,
    }))).toBe(ER_CHECK_VIOLATED);
  });
});

describe('platform_init constraints (platform database)', () => {
  let c: Connection;
  beforeAll(async () => {
    c = await connect(DB.platform);
    await insertRow(c, 'tenants', { id: 5, slug: 'five', name: 'Five' });
    await insertRow(c, 'tenants', { id: 6, slug: 'six', name: 'Six' });
  });
  afterAll(async () => c.end());

  it('chk_tdb_names: database and user are <prefix>_t_<tenant id>', async () => {
    const row = (tenantId: number, dbName: string, dbUser = dbName) => insertRow(c, 'tenant_databases', {
      tenant_id: tenantId, host: 'h', db_name: dbName, db_user: dbUser, enc_key_id: 'k1',
      password_iv: Buffer.alloc(12), password_tag: Buffer.alloc(16),
    });
    expect(await sqlErrno(row(6, 'esim_t_7'))).toBe(ER_CHECK_VIOLATED);
    expect(await sqlErrno(row(6, 'esim_t_6', 'someone_else'))).toBe(ER_CHECK_VIOLATED);
    expect(await sqlErrno(row(6, 'esim_t_16'))).toBe(ER_CHECK_VIOLATED);
    expect(await sqlErrno(row(6, 'esimXt_6'))).toBe(ER_CHECK_VIOLATED);
    await row(5, 'esim_t_5');
    await row(6, 'esimtest_t_6');
  });

  it('login directory CHECKs', async () => {
    const li = (values: Record<string, unknown>) => insertRow(c, 'login_identifiers', values);
    expect(await sqlErrno(li({ type: 'username', value: 'a', principal_type: 'tenant_user', status: 'reserved' })))
      .toBe(ER_CHECK_VIOLATED);
    expect(await sqlErrno(li({ type: 'username', value: 'b', principal_type: 'platform_user', tenant_id: 5, status: 'reserved' })))
      .toBe(ER_CHECK_VIOLATED);
    expect(await sqlErrno(li({ type: 'username', value: 'c', principal_type: 'tenant_user', tenant_id: 5, status: 'active' })))
      .toBe(ER_CHECK_VIOLATED);
    expect(await sqlErrno(li({ type: 'username', value: 'd@x', principal_type: 'tenant_user', tenant_id: 5, status: 'reserved' })))
      .toBe(ER_CHECK_VIOLATED);
    await li({ type: 'email', value: 'd@x', principal_type: 'tenant_user', tenant_id: 5, status: 'reserved' });
    await li({ type: 'username', value: 'e', principal_type: 'tenant_user', tenant_id: 5, user_id: 1, status: 'active' });
  });

  it('keeps platform_audit_logs append-only', async () => {
    const id = await insertRow(c, 'platform_audit_logs', {});
    expect(await sqlErrno(c.query('UPDATE platform_audit_logs SET action = ? WHERE id = ?', ['z', id]))).toBe(ER_SIGNAL);
    expect(await sqlErrno(c.query('DELETE FROM platform_audit_logs WHERE id = ?', [id]))).toBe(ER_SIGNAL);
  });
});

describe('full design (all phases): DDL plus every CHECK and trigger', () => {
  let c: Connection;

  beforeAll(async () => {
    await execScript(DB.full, fs.readFileSync(path.join(ROOT, 'test/generated/full.sql'), 'utf8'));
    for (const f of ['phase1_core', 'phase2_catalogue', 'phase3_money_selling', 'phase5_alerts_documents']) {
      await execScript(DB.full, rawSql(`tenant/raw-sql/${f}.sql`));
    }
    c = await connect(DB.full);
    await insertRow(c, 'tenant', { id: 1, singleton: 1, name: 'Full' });
    // These tests are about CHECKs and triggers, not relations.
    await c.query('SET FOREIGN_KEY_CHECKS = 0');
  });
  afterAll(async () => c.end());

  it('has every table, foreign key, CHECK and trigger of the design', async () => {
    const [counts] = await c.query(
      `SELECT (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME <> '_prisma_migrations') AS tables,
              (SELECT COUNT(*) FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE()) AS fks,
              (SELECT COUNT(*) FROM information_schema.CHECK_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE()) AS checks,
              (SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE()) AS triggers`);
    expect(Number(counts.tables)).toBe(51);
    expect(Number(counts.fks)).toBe(111);
    expect(Number(counts.checks)).toBe(5 + 3 + 10 + 4);
    expect(Number(counts.triggers)).toBe(3 + 2 + 5);
  });

  it('phase 2: price list rates and discounts', async () => {
    expect(await sqlErrno(insertRow(c, 'price_list_rates', { tenant_id: 1, tadig: 'X', cost_per_mb: '-0.01' }))).toBe(ER_CHECK_VIOLATED);
    await insertRow(c, 'price_list_rates', { tenant_id: 1, operator_id: 2, tadig: 'X', cost_per_mb: null });
    for (const percent of ['0', '100']) {
      expect(await sqlErrno(insertRow(c, 'discounts', { tenant_id: 1, reseller_id: 9, percent, plan_key: 0 }))).toBe(ER_CHECK_VIOLATED);
    }
    expect(await sqlErrno(insertRow(c, 'discounts', { tenant_id: 1, reseller_id: 9, percent: '5', plan_id: 4, plan_key: 0 })))
      .toBe(ER_CHECK_VIOLATED);
    await insertRow(c, 'discounts', { tenant_id: 1, reseller_id: 9, percent: '5', plan_id: 4, plan_key: 4 });
  });

  it('phase 3: wallets can never go negative or drift from balance − reserved', async () => {
    const wallet = (v: Record<string, unknown>) => insertRow(c, 'wallets', { tenant_id: 1, currency: 'EUR', ...v });
    expect(await sqlErrno(wallet({ owner_type: 'reseller', owner_key: 0 }))).toBe(ER_CHECK_VIOLATED);
    expect(await sqlErrno(wallet({ owner_type: 'reseller', reseller_id: 3, owner_key: 0 }))).toBe(ER_CHECK_VIOLATED);
    expect(await sqlErrno(wallet({ owner_type: 'tenant', balance: '10', reserved_amount: '4', available_amount: '5', owner_key: 0 })))
      .toBe(ER_CHECK_VIOLATED);
    expect(await sqlErrno(wallet({ owner_type: 'tenant', balance: '-1', available_amount: '-1', owner_key: 0 })))
      .toBe(ER_CHECK_VIOLATED);
    const id = await wallet({ owner_type: 'tenant', balance: '10', reserved_amount: '4', available_amount: '6', owner_key: 0 });
    expect(await sqlErrno(c.query('UPDATE wallets SET balance = balance - 20, available_amount = available_amount - 20 WHERE id = ?', [id])))
      .toBe(ER_CHECK_VIOLATED);
  });

  it('phase 3: holds, usage charges, ledger, top-ups, sale caps', async () => {
    expect(await sqlErrno(insertRow(c, 'wallet_holds', { tenant_id: 1, amount: '0', sized_by: 'zone_max' }))).toBe(ER_CHECK_VIOLATED);
    expect(await sqlErrno(insertRow(c, 'wallet_holds', {
      tenant_id: 1, order_id: 2, amount: '5', consumed_amount: '1', posted_amount: '2', sized_by: 'zone_max',
    }))).toBe(ER_CHECK_VIOLATED);
    expect(await sqlErrno(insertRow(c, 'usage_charges', { tenant_id: 1, hold_id: 1, status: 'posted' }))).toBe(ER_CHECK_VIOLATED);
    expect(await sqlErrno(insertRow(c, 'usage_charges', { tenant_id: 1, hold_id: 2, amount: '-1' }))).toBe(ER_CHECK_VIOLATED);
    expect(await sqlErrno(insertRow(c, 'wallet_ledger', { tenant_id: 1, wallet_id: 1, type: 'topup', amount: '0' }))).toBe(ER_CHECK_VIOLATED);
    expect(await sqlErrno(insertRow(c, 'topup_requests', { tenant_id: 1, amount: '0' }))).toBe(ER_CHECK_VIOLATED);
    await insertRow(c, 'sale_caps', { yesim_account_id: 77, tenant_id: 1, used_count: 0 });
    // used_count is unsigned: a decrement below zero fails in strict mode before the CHECK is reached.
    await expect(c.query('UPDATE sale_caps SET used_count = used_count - 1 WHERE yesim_account_id = 77')).rejects.toThrow();
  });

  it('phase 3: the ledger is append-only', async () => {
    const id = await insertRow(c, 'wallet_ledger', { tenant_id: 1, wallet_id: 1, type: 'topup', amount: '5' });
    expect(await sqlErrno(c.query('UPDATE wallet_ledger SET amount = 6 WHERE id = ?', [id]))).toBe(ER_SIGNAL);
    expect(await sqlErrno(c.query('DELETE FROM wallet_ledger WHERE id = ?', [id]))).toBe(ER_SIGNAL);
  });

  it('phase 5: document CHECKs', async () => {
    const doc = (v: Record<string, unknown>) => insertRow(c, 'invoices', { tenant_id: 1, currency: 'EUR', ...v });
    expect(await sqlErrno(doc({ doc_type: 'invoice', status: 'issued' }))).toBe(ER_CHECK_VIOLATED);
    expect(await sqlErrno(doc({ doc_type: 'invoice', status: 'draft', number: 'INV-1' }))).toBe(ER_CHECK_VIOLATED);
    expect(await sqlErrno(doc({ doc_type: 'credit_note' }))).toBe(ER_CHECK_VIOLATED);
    expect(await sqlErrno(doc({ doc_type: 'receipt' }))).toBe(ER_CHECK_VIOLATED);
    expect(await sqlErrno(doc({ doc_type: 'statement' }))).toBe(ER_CHECK_VIOLATED);
  });

  it('phase 5: issued documents and their items are immutable; drafts are not', async () => {
    const draft = await insertRow(c, 'invoices', { tenant_id: 1, currency: 'EUR', doc_type: 'invoice', status: 'draft' });
    const item = await insertRow(c, 'invoice_items', { tenant_id: 1, invoice_id: draft, item_type: 'other' });
    await c.query("UPDATE invoice_items SET description = 'changed' WHERE id = ?", [item]);
    await c.query("UPDATE invoices SET status = 'issued', number = 'INV-2026-000001' WHERE id = ?", [draft]);
    expect(await sqlErrno(c.query('UPDATE invoices SET total = 9 WHERE id = ?', [draft]))).toBe(ER_SIGNAL);
    expect(await sqlErrno(c.query('DELETE FROM invoices WHERE id = ?', [draft]))).toBe(ER_SIGNAL);
    expect(await sqlErrno(insertRow(c, 'invoice_items', { tenant_id: 1, invoice_id: draft, item_type: 'other' }))).toBe(ER_SIGNAL);
    expect(await sqlErrno(c.query("UPDATE invoice_items SET description = 'again' WHERE id = ?", [item]))).toBe(ER_SIGNAL);
    expect(await sqlErrno(c.query('DELETE FROM invoice_items WHERE id = ?', [item]))).toBe(ER_SIGNAL);
  });
});

describe('grants: a runtime tenant user has DML rights on its own database only', () => {
  const user = 'esimverify_rt1';
  const password = randomBytes(32).toString('hex');
  let rt: Connection;

  beforeAll(async () => {
    await withConn(DB.t1, async (c) => {
      await c.query(`DROP USER IF EXISTS '${user}'@'%'`);
      await c.query(`CREATE USER '${user}'@'%' IDENTIFIED BY '${password}'`);
      await c.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON \`${DB.t1}\`.* TO '${user}'@'%'`);
    });
    rt = await connect(DB.t1, { ...admin, user, password });
  });
  afterAll(async () => {
    await rt?.end();
    await withConn(DB.t1, (c) => c.query(`DROP USER IF EXISTS '${user}'@'%'`));
  });

  it('can read, write and lock rows', async () => {
    await rt.query('SELECT id FROM tenant');
    await rt.beginTransaction();
    await rt.query('SELECT id FROM tenant WHERE id = 1 FOR UPDATE');
    await rt.rollback();
    await insertRow(rt, 'settings', { tenant_id: 1, key: `k${Date.now()}` });
  });

  it('cannot drop triggers, alter tables or touch another database', async () => {
    expect(await sqlErrno(rt.query('DROP TRIGGER trg_audit_logs_no_update'))).toBe(ER_TABLEACCESS_DENIED);
    expect(await sqlErrno(rt.query('ALTER TABLE users ADD COLUMN x INT'))).toBe(ER_TABLEACCESS_DENIED);
    expect(await sqlErrno(rt.query(`SELECT 1 FROM \`${DB.t2}\`.users`))).toBe(ER_TABLEACCESS_DENIED);
    expect(await sqlErrno(rt.query('CREATE DATABASE esimverify_nope'))).toBe(ER_DBACCESS_DENIED);
  });

  it('is still stopped by the append-only trigger', async () => {
    const id = await insertRow(rt, 'audit_logs', { tenant_id: 1, actor_type: 'system', action: 'x', entity_type: 'y' });
    expect(await sqlErrno(rt.query('DELETE FROM audit_logs WHERE id = ?', [id]))).toBe(ER_SIGNAL);
  });
});

describe('runtime queries through Prisma with the MariaDB adapter', () => {
  let db: FullClient;

  beforeAll(async () => {
    db = new FullClient({ adapter: adapter(DB.full, admin, 10) });
    await db.$executeRaw`SET FOREIGN_KEY_CHECKS = 1`;
  });
  afterAll(async () => db.$disconnect());

  it('runs in UTC', async () => {
    const [row] = await db.$queryRaw<Array<{ tz: string; drift: number | bigint }>>`
      SELECT @@session.time_zone AS tz, ABS(TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(), NOW())) AS drift`;
    expect(row?.tz).toBe('+00:00');
    expect(Number(row?.drift)).toBe(0);
  });

  it('pool reservation: FOR UPDATE SKIP LOCKED gives parallel transactions different rows (A34)', async () => {
    await db.esimPool.createMany({
      data: [1, 2, 3].map((n) => ({
        tenantId: 1, yesimAccountId: 10, yesimSubscriberId: 900 + n, iccid: `8900000000000000${n}`, firstSeenAt: new Date(),
      })),
    });
    // Raw results return INT UNSIGNED as bigint: repositories convert IDs explicitly.
    const reserve = async (tx: Parameters<Parameters<FullClient['$transaction']>[0]>[0]) => {
      const rows = await tx.$queryRaw<Array<{ id: bigint }>>`
        SELECT id, yesim_subscriber_id FROM esim_pool
         WHERE tenant_id = ${1} AND status = 'available' ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED`;
      expect(typeof rows[0]?.id).toBe('bigint');
      return rows.map((r) => ({ id: Number(r.id) }));
    };
    let releaseA!: () => void;
    const gateA = new Promise<void>((r) => { releaseA = r; });
    let aReady!: (id: number) => void;
    const aHas = new Promise<number>((r) => { aReady = r; });
    const a = db.$transaction(async (tx) => {
      const [row] = await reserve(tx);
      const { count } = await tx.esimPool.updateMany({ where: { id: row!.id, tenantId: 1, status: 'available' }, data: { status: 'reserved' } });
      expect(count).toBe(1);
      aReady(row!.id);
      await gateA;
      return row!.id;
    }, { timeout: 20_000 });
    const aId = await Promise.race([aHas, a.then(() => { throw new Error('A finished before reserving'); })]);
    const bId = await db.$transaction(async (tx) => {
      const [row] = await reserve(tx);
      await tx.esimPool.updateMany({ where: { id: row!.id, tenantId: 1, status: 'available' }, data: { status: 'reserved' } });
      return row!.id;
    });
    releaseA();
    expect(await a).toBe(aId);
    expect(bId).not.toBe(aId);
  });

  it('report queries: GROUP BY DATE_FORMAT with ONLY_FULL_GROUP_BY', async () => {
    const [mode] = await db.$queryRaw<Array<{ m: string }>>`SELECT @@session.sql_mode AS m`;
    expect(mode?.m).toContain('ONLY_FULL_GROUP_BY');
    const tenantId = 1;
    await db.$queryRaw`
      SELECT DATE_FORMAT(usage_date, '%Y-%m') AS period, reseller_id, SUM(amount) AS revenue, SUM(cost_amount) AS cost
        FROM usage_charges WHERE tenant_id = ${tenantId} GROUP BY period, reseller_id ORDER BY period`;
    await db.$queryRaw`
      SELECT DATE_FORMAT(created_at, '%Y-%m-%d') AS day, type, SUM(amount) AS total, COUNT(*) AS n
        FROM wallet_ledger WHERE tenant_id = ${tenantId} GROUP BY day, type ORDER BY day`;
    await db.$queryRaw`
      SELECT esim_id, SUM(data_bytes) AS bytes FROM usage_daily
       WHERE tenant_id = ${tenantId} AND usage_date >= ${new Date('2026-01-01')} GROUP BY esim_id ORDER BY bytes DESC LIMIT 10`;
  });

  describe('upsert locking (sale cap, usage accrual, document numbers)', () => {
    const key = (docType: 'invoice' | 'receipt' | 'statement' | 'credit_note', seqYear: number) => ({
      tenantId_docType_seqYear: { tenantId: 1, docType, seqYear },
    });
    const next = (docType: 'invoice' | 'receipt' | 'statement' | 'credit_note', seqYear: number) =>
      db.$transaction((tx) => tx.documentSequence.upsert({
        where: key(docType, seqYear),
        create: { tenantId: 1, docType, seqYear, lastNumber: 1 },
        update: { lastNumber: { increment: 1 } },
      }), { timeout: 20_000 }).then((r) => r.lastNumber);

    it('on an existing row, parallel upserts get gap-free unique numbers', async () => {
      await next('invoice', 2026);
      const numbers = await Promise.all(Array.from({ length: 25 }, () => next('invoice', 2026)));
      expect([...numbers].sort((a, b) => a - b)).toEqual(Array.from({ length: 25 }, (_, i) => i + 2));
    });

    it('holds the row lock until commit: a second transaction waits', async () => {
      await next('receipt', 2026);
      let releaseA!: () => void;
      const gate = new Promise<void>((r) => { releaseA = r; });
      let aDone = 0;
      const a = db.$transaction(async (tx) => {
        const r = await tx.documentSequence.upsert({
          where: key('receipt', 2026), create: { tenantId: 1, docType: 'receipt', seqYear: 2026, lastNumber: 1 },
          update: { lastNumber: { increment: 1 } },
        });
        await gate;
        aDone = Date.now();
        return r.lastNumber;
      }, { timeout: 20_000 });
      await new Promise((r) => setTimeout(r, 200));
      const b = next('receipt', 2026).then((n) => ({ n, at: Date.now() }));
      await new Promise((r) => setTimeout(r, 400));
      releaseA();
      const [aNumber, bResult] = await Promise.all([a, b]);
      expect(aNumber).toBe(2);
      expect(bResult.n).toBe(3);
      expect(bResult.at).toBeGreaterThanOrEqual(aDone);
    });

    it('on first use (no row yet), parallel upserts never hand out a number twice', async () => {
      const results = await Promise.allSettled(Array.from({ length: 10 }, () => next('statement', 2031)));
      const ok = results.filter((r): r is PromiseFulfilledResult<number> => r.status === 'fulfilled').map((r) => r.value);
      const failed = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
      for (const f of failed) expect(String((f.reason as { code?: string }).code)).toBe('P2002');
      expect(new Set(ok).size).toBe(ok.length);
      const row = await db.documentSequence.findUniqueOrThrow({ where: key('statement', 2031) });
      expect(row.lastNumber).toBe(ok.length);
      // Recorded for the phase summary: how many first-use races lost with a unique violation (retry needed).
      fs.writeFileSync(path.join(ROOT, 'test/generated/upsert-first-use.json'),
        JSON.stringify({ attempts: 10, succeeded: ok.length, uniqueViolations: failed.length }));
    });

    it('conditional counters: sale cap and daily counter never pass their limit', async () => {
      await db.saleCap.create({ data: { yesimAccountId: 501, tenantId: 1 } });
      const takes = await Promise.all(Array.from({ length: 30 }, () =>
        db.saleCap.updateMany({ where: { yesimAccountId: 501, usedCount: { lt: 15 } }, data: { usedCount: { increment: 1 } } })));
      expect(takes.filter((t) => t.count === 1)).toHaveLength(15);
      const day = new Date('2026-10-29T00:00:00Z');
      await db.salesDailyCounter.create({ data: { tenantId: 1, day } });
      const tries = await Promise.all(Array.from({ length: 12 }, () =>
        db.salesDailyCounter.updateMany({ where: { tenantId: 1, day, attempts: { lt: 3 } }, data: { attempts: { increment: 1 } } })));
      expect(tries.filter((t) => t.count === 1)).toHaveLength(3);
    });
  });
});

describe('several Prisma clients with the MariaDB adapter in one process', () => {
  it('each client reads only its own database, also when used concurrently', async () => {
    await withConn(DB.t2, (c) => insertRow(c, 'tenant', { id: 2, singleton: 1, name: 'Tenant two' }));
    const one = new TenantClient({ adapter: adapter(DB.t1) });
    const two = new TenantClient({ adapter: adapter(DB.t2) });
    try {
      const reads = await Promise.all(Array.from({ length: 60 }, (_, i) =>
        (i % 2 === 0 ? one : two).tenant.findFirstOrThrow().then((t) => ({ expected: i % 2 === 0 ? 1 : 2, got: t.id }))));
      for (const r of reads) expect(r.got).toBe(r.expected);
    } finally {
      await Promise.all([one.$disconnect(), two.$disconnect()]);
    }
  });
});
