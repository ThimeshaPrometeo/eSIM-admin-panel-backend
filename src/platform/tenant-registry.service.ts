// Cached reads of the tenant registry (tenants + tenant_databases), TENANT_REGISTRY_CACHE_S (architecture §14.2).
import { Inject, Injectable } from '@nestjs/common';
import { APP_ENV } from '../config/config.module';
import type { AppEnv } from '../config/env';
import type { TenantSchemaStatus, TenantStatus } from '../generated/platform/enums';
import { PlatformPrismaService } from '../prisma/platform-prisma.service';

export interface TenantRegistryEntry {
  tenantId: number;
  status: TenantStatus;
  name: string;
  currency: string;
  featuresVersion: number;
  database: {
    host: string;
    port: number;
    dbName: string;
    dbUser: string;
    passwordCiphertext: Buffer;
    passwordIv: Buffer;
    passwordTag: Buffer;
    encKeyId: string;
    poolSize: number | null;
    schemaVersion: string | null;
    schemaStatus: TenantSchemaStatus;
  } | null;
}

@Injectable()
export class TenantRegistryService {
  private readonly cache = new Map<number, { entry: TenantRegistryEntry | null; at: number }>();

  constructor(
    private readonly platform: PlatformPrismaService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  async get(tenantId: number): Promise<TenantRegistryEntry | null> {
    const hit = this.cache.get(tenantId);
    if (hit && Date.now() - hit.at < this.env.db.registryCacheSeconds * 1000) return hit.entry;
    const t = await this.platform.client.tenant.findUnique({ where: { id: tenantId }, include: { database: true } });
    const entry: TenantRegistryEntry | null = t
      ? {
          tenantId: t.id,
          status: t.status,
          name: t.name,
          currency: t.currency,
          featuresVersion: t.featuresVersion,
          database: t.database
            ? {
                host: t.database.host,
                port: t.database.port,
                dbName: t.database.dbName,
                dbUser: t.database.dbUser,
                passwordCiphertext: Buffer.from(t.database.passwordCiphertext),
                passwordIv: Buffer.from(t.database.passwordIv),
                passwordTag: Buffer.from(t.database.passwordTag),
                encKeyId: t.database.encKeyId,
                poolSize: t.database.poolSize,
                schemaVersion: t.database.schemaVersion,
                schemaStatus: t.database.schemaStatus,
              }
            : null,
        }
      : null;
    this.cache.set(tenantId, { entry, at: Date.now() });
    return entry;
  }

  invalidate(tenantId: number): void {
    this.cache.delete(tenantId);
  }
}
