// GET /health (endpoints.md): pings the platform DB; counts active tenants that can't be served. No tenant
// names, never Yesim.
import { Controller, Get } from '@nestjs/common';
import { Public } from '../../common/decorators';
import { PlatformAccess } from '../../platform/platform-access';
import { TENANT_SCHEMA_VERSION } from '../../prisma/tenant-schema-version';

const VERSION = process.env.npm_package_version ?? '0.1.0';

@Controller('health')
@Public()
export class HealthController {
  constructor(private readonly access: PlatformAccess) {}

  @Get()
  async health() {
    const db = this.access.crossTenant('health check');
    try {
      const tenants = await db.tenant.findMany({ where: { status: 'active' }, include: { database: { select: { schemaStatus: true, schemaVersion: true } } } });
      const unavailable = tenants.filter((t) => !t.database || t.database.schemaStatus === 'failed' ||
        !t.database.schemaVersion || t.database.schemaVersion < TENANT_SCHEMA_VERSION).length;
      return { status: 'ok', db: 'up', version: VERSION, time: new Date().toISOString(), tenantsUnavailable: unavailable };
    } catch {
      return { status: 'degraded', db: 'down', version: VERSION, time: new Date().toISOString(), tenantsUnavailable: null };
    }
  }
}
