// Shared setup for the manual scripts (CONVENTIONS "Scripts and jobs"): only scripts may hold the provisioner
// account. Nothing secret is printed.
import { loadDotEnv, parseEnv, type AppEnv } from '../../src/config/env';
import type { PrismaClient } from '../../src/generated/platform/client';
import { TenantMigrator } from '../../src/platform/migrations/tenant-migrator';
import { MysqlAdmin } from '../../src/platform/provisioning/mysql-admin';
import type { ProvisionDeps } from '../../src/platform/provisioning/provisioner';
import { createPlatformClient } from '../../src/prisma/platform-prisma.service';

export interface Kit {
  env: AppEnv;
  provisionerUrl: string;
  platform(): PrismaClient;
  admin(): Promise<MysqlAdmin>;
  migrator: TenantMigrator;
  provisionDeps(): Promise<ProvisionDeps>;
  close(): Promise<void>;
}

export function kit(): Kit {
  loadDotEnv('script');
  const env = parseEnv(process.env, 'script');
  const provisionerUrl = env.db.provisionerUrl;
  if (!provisionerUrl) throw new Error('MYSQL_PROVISIONER_URL is required for this script: add it to .env (see .env.example)');
  let platform: PrismaClient | undefined;
  let admin: MysqlAdmin | undefined;
  const migrator = new TenantMigrator(provisionerUrl, env.db.tlsCaFile);
  const self: Kit = {
    env, provisionerUrl, migrator,
    platform: () => (platform ??= createPlatformClient(env.db.platformUrl, 3, env.db.tlsCaFile)),
    admin: async () => (admin ??= await MysqlAdmin.connect(provisionerUrl, env.db.tlsCaFile)),
    provisionDeps: async () => ({
      db: self.platform(), admin: await self.admin(), migrator, tenantDbKeys: env.db.tenantDbKeys, tenantHost: env.db.tenantHost,
      tenantPort: env.db.tenantPort, tenantPrefix: env.db.tenantPrefix, tenantAppHost: env.db.tenantAppHost, tlsCaFile: env.db.tlsCaFile,
      log: (l: string) => console.log(l),
    }),
    close: async () => {
      await platform?.$disconnect();
      await admin?.close();
    },
  };
  return self;
}

export function args(argv = process.argv.slice(2)): Map<string, string | true> {
  const out = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]!;
    if (!a.startsWith('--')) throw new Error(`Unexpected argument ${a}`);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      out.set(a.slice(2), next);
      i += 1;
    } else out.set(a.slice(2), true);
  }
  return out;
}

export function str(a: Map<string, string | true>, name: string): string {
  const v = a.get(name);
  if (typeof v !== 'string' || !v) throw new Error(`--${name} is required`);
  return v;
}

export async function main(fn: () => Promise<number | void>): Promise<void> {
  try {
    process.exitCode = (await fn()) ?? 0;
  } catch (err) {
    console.error(`Error: ${(err as Error).message}`);
    process.exitCode = 1;
  }
}
