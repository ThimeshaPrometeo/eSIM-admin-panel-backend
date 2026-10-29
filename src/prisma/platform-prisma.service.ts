// The one platform-database client (D22). Used only by src/platform, modules/tenants and the auth directory
// lookup; cross-tenant reads go through PlatformAccess.crossTenant(reason) (D41).
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { APP_ENV } from '../config/config.module';
import type { AppEnv } from '../config/env';
import { PrismaClient } from '../generated/platform/client';
import { mysqlTls, parseMysqlUrl } from './db-tls';

export function createPlatformClient(url: string, poolSize: number, caFile: string | undefined): PrismaClient {
  const a = parseMysqlUrl(url);
  return new PrismaClient({
    adapter: new PrismaMariaDb({
      host: a.host, port: a.port, user: a.user, password: a.password, database: a.database,
      connectionLimit: poolSize, ssl: mysqlTls(caFile),
    }),
  });
}

@Injectable()
export class PlatformPrismaService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PlatformPrismaService.name);
  readonly client: PrismaClient;

  constructor(@Inject(APP_ENV) env: AppEnv) {
    this.client = createPlatformClient(env.db.platformUrl, env.db.platformPoolSize, env.db.tlsCaFile);
  }

  async onModuleInit(): Promise<void> {
    const [row] = await this.client.$queryRaw<Array<{ tz: string }>>`SELECT @@session.time_zone AS tz`;
    if (row?.tz !== '+00:00' && row?.tz !== 'UTC') {
      throw new Error(`MySQL session time_zone is ${row?.tz}; it must be +00:00 (schema-tenant.md §1)`);
    }
    this.logger.log('Platform database connected');
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.$disconnect();
  }
}
