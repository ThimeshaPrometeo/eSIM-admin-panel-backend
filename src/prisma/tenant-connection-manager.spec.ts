import { seal } from '../common/crypto/aes-gcm';
import type { AppEnv } from '../config/env';
import type { TenantRegistryEntry, TenantRegistryService } from '../platform/tenant-registry.service';
import { TenantConnectionManager, TenantUnavailableError, type TenantClientFactory } from './tenant-connection-manager';
import { TENANT_SCHEMA_VERSION } from './tenant-schema-version';

const ring = { keys: new Map([['k1', Buffer.alloc(32, 7)]]), currentKeyId: 'k1' };

function entry(tenantId: number, over: Partial<TenantRegistryEntry> = {}, db: Partial<NonNullable<TenantRegistryEntry['database']>> = {}): TenantRegistryEntry {
  const s = seal(ring, 'secret');
  return {
    tenantId, status: 'active', name: 't', currency: 'EUR', featuresVersion: 0, ...over,
    database: {
      host: 'h', port: 3306, dbName: `esim_t_${tenantId}`, dbUser: `esim_t_${tenantId}`, passwordCiphertext: s.ciphertext, passwordIv: s.iv,
      passwordTag: s.tag, encKeyId: s.keyId, poolSize: null, schemaVersion: TENANT_SCHEMA_VERSION, schemaStatus: 'ok', ...db,
    },
  };
}

function setup(entries: Record<number, TenantRegistryEntry | null>, opts: { boundTo?: (id: number) => number; max?: number } = {}) {
  const disconnects: number[] = [];
  const created: number[] = [];
  const factory = jest.fn((tenantId: number, address: { password: string }) => {
    created.push(tenantId);
    expect(address.password).toBe('secret');
    return {
      tenant: { findFirst: jest.fn(async () => ({ id: opts.boundTo ? opts.boundTo(tenantId) : tenantId })) },
      $disconnect: jest.fn(async () => { disconnects.push(tenantId); }),
    };
  }) as unknown as TenantClientFactory;
  const registry = { get: jest.fn(async (id: number) => entries[id] ?? null), invalidate: jest.fn() } as unknown as TenantRegistryService;
  const env = { db: { tenantDbKeys: ring, tenantPoolSize: 5, tenantClientMax: opts.max ?? 50, tenantClientIdleMs: 1000, tlsCaFile: undefined } } as unknown as AppEnv;
  return { manager: new TenantConnectionManager(registry, env, factory), created, disconnects };
}

describe('TenantConnectionManager', () => {
  it('creates one client per tenant, even for concurrent first requests (single-flight)', async () => {
    const { manager, created } = setup({ 1: entry(1) });
    const leases = await Promise.all([manager.acquire(1), manager.acquire(1), manager.acquire(1)]);
    expect(created).toEqual([1]);
    expect(new Set(leases.map((l) => l.client)).size).toBe(1);
  });

  it('refuses unknown, provisioning, archived and suspended tenants with a generic 401', async () => {
    const { manager } = setup({ 2: entry(2, { status: 'provisioning' }), 3: entry(3, { status: 'archived' }), 4: entry(4, { status: 'suspended' }) });
    for (const id of [1, 2, 3, 4]) {
      await expect(manager.acquire(id)).rejects.toBeInstanceOf(TenantUnavailableError);
    }
    await expect(manager.acquire(0)).rejects.toMatchObject({ httpStatus: 401 });
  });

  it('answers 503 TENANT_MAINTENANCE for a failed or older schema', async () => {
    const { manager } = setup({ 1: entry(1, {}, { schemaStatus: 'failed' }), 2: entry(2, {}, { schemaVersion: '20000101000000_old' }) });
    await expect(manager.acquire(1)).rejects.toMatchObject({ httpStatus: 503, code: 'TENANT_MAINTENANCE' });
    await expect(manager.acquire(2)).rejects.toMatchObject({ httpStatus: 503, code: 'TENANT_MAINTENANCE' });
  });

  it('closes the client and refuses the tenant when the database is bound to another tenant', async () => {
    const { manager, disconnects } = setup({ 2: entry(2) }, { boundTo: () => 1 });
    await expect(manager.acquire(2)).rejects.toBeInstanceOf(TenantUnavailableError);
    expect(disconnects).toEqual([2]);
    expect(manager.openClients()).toEqual([]);
  });

  it('never closes a leased client; invalidate closes it when the last lease is released', async () => {
    const { manager, disconnects, created } = setup({ 1: entry(1) });
    const lease = await manager.acquire(1);
    manager.invalidate(1);
    expect(disconnects).toEqual([]);
    const next = await manager.acquire(1);
    expect(created).toEqual([1, 1]);
    lease.release();
    lease.release(); // idempotent
    expect(disconnects).toEqual([1]);
    next.release();
  });

  it('evicts the least recently used idle client when full, and refuses when none is idle', async () => {
    const { manager, disconnects } = setup({ 1: entry(1), 2: entry(2), 3: entry(3) }, { max: 2 });
    const a = await manager.acquire(1);
    a.release();
    const b = await manager.acquire(2);
    await manager.acquire(3);
    expect(disconnects).toEqual([1]);
    await expect(manager.acquire(1)).rejects.toMatchObject({ httpStatus: 503, code: 'TENANT_CAPACITY' });
    b.release();
  });

  it('sweeps clients idle longer than TENANT_CLIENT_IDLE_MS', async () => {
    const { manager, disconnects } = setup({ 1: entry(1) });
    (await manager.acquire(1)).release();
    await new Promise((r) => setTimeout(r, 1100));
    await manager.sweepIdle();
    expect(disconnects).toEqual([1]);
  });
});
