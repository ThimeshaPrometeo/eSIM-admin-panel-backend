// Creates tenant Prisma clients. Only TenantConnectionManager (and the provisioning scripts, for a tenant they
// are creating) call this: there is no injectable tenant client and no tenant URL in env (D22).
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaClient } from '../generated/tenant/client';
import type { TlsOptions } from './db-tls';
import { tenantGuardExtension } from './tenant-guard.extension';

export interface TenantDbAddress {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  poolSize: number;
  tls: TlsOptions;
}

export function createTenantClient(tenantId: number, a: TenantDbAddress) {
  const base = new PrismaClient({
    adapter: new PrismaMariaDb({
      host: a.host, port: a.port, user: a.user, password: a.password, database: a.database,
      connectionLimit: a.poolSize, ssl: a.tls,
    }),
  });
  return base.$extends(tenantGuardExtension(tenantId));
}

export type TenantDbClient = ReturnType<typeof createTenantClient>;
export type Tx = Parameters<Parameters<TenantDbClient['$transaction']>[0]>[0];
