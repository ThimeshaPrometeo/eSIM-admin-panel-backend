// TenantConnectionManager (architecture §14.2): the only source of tenant database clients. Registry check,
// single-flight client creation, binding check, leases, LRU eviction of idle clients, idle sweep, invalidate.
import { Inject, Injectable, Logger, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import { APP_ENV } from '../config/config.module';
import type { AppEnv } from '../config/env';
import { open } from '../common/crypto/aes-gcm';
import { AppError, ServiceUnavailableError } from '../common/utils/errors';
import { TenantRegistryService, type TenantRegistryEntry } from '../platform/tenant-registry.service';
import { mysqlTls } from './db-tls';
import type { TenantDbAddress, TenantDbClient } from './tenant-client';
import { TENANT_SCHEMA_VERSION } from './tenant-schema-version';

export interface TenantLease {
  readonly tenantId: number;
  readonly client: TenantDbClient;
  release(): void;
}

/** Unknown, not yet provisioned, archived or suspended tenant: callers answer with a generic 401 (404 for webhooks). */
export class TenantUnavailableError extends AppError {
  constructor(readonly tenantId: number, readonly reason: string) {
    super('UNAUTHENTICATED', 401, 'Invalid credentials');
  }
}

export const TENANT_CLIENT_FACTORY = Symbol('TENANT_CLIENT_FACTORY');
export type TenantClientFactory = (tenantId: number, address: TenantDbAddress) => TenantDbClient;

interface Entry {
  client: TenantDbClient;
  inFlight: number;
  lastUsedAt: number;
  retired: boolean;
}

@Injectable()
export class TenantConnectionManager implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(TenantConnectionManager.name);
  private readonly entries = new Map<number, Entry>();
  private readonly pending = new Map<number, Promise<Entry>>();
  private sweepTimer: NodeJS.Timeout | undefined;

  constructor(
    private readonly registry: TenantRegistryService,
    @Inject(APP_ENV) private readonly env: AppEnv,
    @Inject(TENANT_CLIENT_FACTORY) private readonly factory: TenantClientFactory,
  ) {}

  onModuleInit(): void {
    this.sweepTimer = setInterval(() => void this.sweepIdle(), 60_000);
    this.sweepTimer.unref();
  }

  async acquire(tenantId: number): Promise<TenantLease> {
    if (!Number.isInteger(tenantId) || tenantId <= 0) throw new TenantUnavailableError(tenantId, 'invalid id');
    const registryEntry = await this.registry.get(tenantId);
    this.checkServable(tenantId, registryEntry);
    let entry = this.entries.get(tenantId);
    if (!entry) {
      let creating = this.pending.get(tenantId);
      if (!creating) {
        creating = this.create(tenantId, registryEntry!).finally(() => this.pending.delete(tenantId));
        this.pending.set(tenantId, creating);
      }
      entry = await creating;
    }
    entry.inFlight += 1;
    entry.lastUsedAt = Date.now();
    let released = false;
    const held = entry;
    return {
      tenantId,
      client: held.client,
      release: () => {
        if (released) return;
        released = true;
        held.inFlight -= 1;
        held.lastUsedAt = Date.now();
        if (held.retired && held.inFlight === 0) void this.close(tenantId, held);
      },
    };
  }

  /** Registry, credentials or connection settings changed: new leases get a new client (architecture §14.2). */
  invalidate(tenantId: number): void {
    this.registry.invalidate(tenantId);
    const entry = this.entries.get(tenantId);
    if (!entry) return;
    this.entries.delete(tenantId);
    entry.retired = true;
    if (entry.inFlight === 0) void this.close(tenantId, entry);
  }

  /** Open client count, for /health and tests. */
  openClients(): number[] {
    return [...this.entries.keys()];
  }

  async sweepIdle(): Promise<void> {
    const cutoff = Date.now() - this.env.db.tenantClientIdleMs;
    for (const [tenantId, entry] of this.entries) {
      if (entry.inFlight === 0 && entry.lastUsedAt < cutoff) {
        this.entries.delete(tenantId);
        await this.close(tenantId, entry);
      }
    }
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    const all = [...this.entries.entries()];
    this.entries.clear();
    await Promise.all(all.map(([id, e]) => this.close(id, e)));
  }

  private checkServable(tenantId: number, t: TenantRegistryEntry | null): void {
    if (!t || !t.database) throw new TenantUnavailableError(tenantId, 'unknown');
    if (t.status === 'suspended') throw new TenantUnavailableError(tenantId, 'suspended');
    if (t.status !== 'active') throw new TenantUnavailableError(tenantId, t.status);
    const { schemaStatus, schemaVersion } = t.database;
    if (schemaStatus === 'failed' || !schemaVersion || schemaVersion < TENANT_SCHEMA_VERSION) {
      throw new ServiceUnavailableError('TENANT_MAINTENANCE', 'This account is under maintenance. Try again later.');
    }
  }

  private async create(tenantId: number, t: TenantRegistryEntry): Promise<Entry> {
    await this.makeRoom();
    const db = t.database!;
    const password = open(this.env.db.tenantDbKeys, {
      ciphertext: db.passwordCiphertext, iv: db.passwordIv, tag: db.passwordTag, keyId: db.encKeyId,
    }).toString('utf8');
    const client = this.factory(tenantId, {
      host: db.host, port: db.port, user: db.dbUser, password, database: db.dbName,
      poolSize: db.poolSize ?? this.env.db.tenantPoolSize, tls: mysqlTls(this.env.db.tlsCaFile),
    });
    // Binding check (architecture §10 layer 3): the database's own tenant row must be this tenant.
    let boundId: number | undefined;
    try {
      boundId = (await client.tenant.findFirst({ select: { id: true } }))?.id;
    } catch (err) {
      await client.$disconnect().catch(() => undefined);
      this.logger.error(`Tenant ${tenantId}: database unreachable (${(err as Error).message})`);
      throw new ServiceUnavailableError('TENANT_UNAVAILABLE', 'This account is temporarily unavailable.');
    }
    if (boundId !== tenantId) {
      await client.$disconnect().catch(() => undefined);
      this.logger.error(`TENANT_DB_MISMATCH: registry tenant ${tenantId} points at a database bound to ${String(boundId)}`);
      throw new TenantUnavailableError(tenantId, 'binding check failed');
    }
    const entry: Entry = { client, inFlight: 0, lastUsedAt: Date.now(), retired: false };
    this.entries.set(tenantId, entry);
    return entry;
  }

  private async makeRoom(): Promise<void> {
    if (this.entries.size + this.pending.size <= this.env.db.tenantClientMax - 1) return;
    let lru: [number, Entry] | undefined;
    for (const pair of this.entries) {
      if (pair[1].inFlight === 0 && (!lru || pair[1].lastUsedAt < lru[1].lastUsedAt)) lru = pair;
    }
    if (!lru) throw new ServiceUnavailableError('TENANT_CAPACITY', 'Too many accounts are active. Try again shortly.');
    this.entries.delete(lru[0]);
    await this.close(lru[0], lru[1]);
  }

  private async close(tenantId: number, entry: Entry): Promise<void> {
    try {
      await entry.client.$disconnect();
    } catch (err) {
      this.logger.warn(`Tenant ${tenantId}: error closing client (${(err as Error).message})`);
    }
  }
}
