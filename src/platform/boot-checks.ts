// Boot checks: the permission catalogue in the platform DB must match the code (permissions.md §2.1), and the
// connection budget should fit MySQL's max_connections (architecture §12).
import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { APP_ENV } from '../config/config.module';
import type { AppEnv } from '../config/env';
import { catalogueHash } from '../config/permission-catalogue';
import { CATALOGUE_HASH_KEY } from '../common/permissions/envelopes.repository';
import { PlatformPrismaService } from '../prisma/platform-prisma.service';

@Injectable()
export class BootChecks implements OnApplicationBootstrap {
  private readonly logger = new Logger('BootChecks');

  constructor(private readonly platform: PlatformPrismaService, @Inject(APP_ENV) private readonly env: AppEnv) {}

  async onApplicationBootstrap(): Promise<void> {
    const meta = await this.platform.client.platformMeta.findUnique({ where: { key: CATALOGUE_HASH_KEY } });
    if (meta?.value !== catalogueHash()) {
      throw new Error('The permission catalogue in the platform database is out of date: run npm run permissions:sync');
    }
    const [row] = await this.platform.client.$queryRaw<Array<{ max: bigint | number }>>`SELECT @@max_connections AS max`;
    const budget = this.env.db.platformPoolSize + this.env.db.tenantClientMax * this.env.db.tenantPoolSize;
    if (row && budget > Number(row.max) * 0.8) {
      this.logger.warn(`Connection budget ${budget} exceeds 80% of MySQL max_connections (${String(row.max)})`);
    }
  }
}
