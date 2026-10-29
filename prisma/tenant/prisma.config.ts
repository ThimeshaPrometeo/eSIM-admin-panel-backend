// Prisma config for tenant databases (architecture §13, §14.5). The migration runner passes the tenant's
// provisioner URL in TENANT_MIGRATE_URL through the child's environment; it is never on a command line.
import path from 'node:path';
import { defineConfig } from 'prisma/config';

const url = process.env.TENANT_MIGRATE_URL;

export default defineConfig({
  schema: path.join(__dirname, 'schema.prisma'),
  migrations: { path: path.join(__dirname, 'migrations') },
  ...(url ? { datasource: { url } } : {}),
});
