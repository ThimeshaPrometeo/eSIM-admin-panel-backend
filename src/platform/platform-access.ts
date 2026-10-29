// Explicit, logged bypass for platform-database reads that span tenants (D41): the login-directory lookup,
// registry lists for jobs and the migration runner, and platform-owner work. A reason is mandatory.
import { Injectable, Logger } from '@nestjs/common';
import type { PrismaClient } from '../generated/platform/client';
import { PlatformPrismaService } from '../prisma/platform-prisma.service';

@Injectable()
export class PlatformAccess {
  private readonly logger = new Logger('PlatformAccess');

  constructor(private readonly platform: PlatformPrismaService) {}

  crossTenant(reason: string): PrismaClient {
    if (!reason || reason.trim().length < 3) throw new Error('PlatformAccess.crossTenant needs a reason');
    this.logger.debug(`cross-tenant platform access: ${reason}`);
    return this.platform.client;
  }
}
