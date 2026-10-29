// Prisma config for the platform database (architecture §13). Migrations run with the provisioner account,
// never with the runtime user: PLATFORM_MIGRATE_URL, or MYSQL_PROVISIONER_URL + PLATFORM_DB_NAME.
import path from 'node:path';
import { defineConfig } from 'prisma/config';

function migrateUrl(): string | undefined {
  if (process.env.PLATFORM_MIGRATE_URL) return process.env.PLATFORM_MIGRATE_URL;
  const provisioner = process.env.MYSQL_PROVISIONER_URL;
  if (!provisioner) return undefined;
  return `${provisioner.replace(/\/+$/, '')}/${process.env.PLATFORM_DB_NAME ?? 'esim_platform'}`;
}

const url = migrateUrl();

export default defineConfig({
  schema: path.join(__dirname, 'schema.prisma'),
  migrations: { path: path.join(__dirname, 'migrations') },
  ...(url ? { datasource: { url } } : {}),
});
