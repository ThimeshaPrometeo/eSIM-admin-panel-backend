// Platform database setup for local development and tests: create the database and its DML-only runtime user
// (from PLATFORM_DATABASE_URL), then apply the platform migrations with the provisioner account.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { formatMysqlUrl, parseMysqlUrl } from '../../prisma/db-tls';
import type { MysqlAdmin } from './mysql-admin';

export async function ensurePlatformDatabase(admin: MysqlAdmin, platformUrl: string): Promise<string> {
  const a = parseMysqlUrl(platformUrl);
  if (!a.database) throw new Error('PLATFORM_DATABASE_URL must name the database');
  await admin.createDatabase(a.database, 'platform');
  await admin.ensureDmlUser(a.user, '%', a.password, a.database, 'platform');
  return a.database;
}

export function migratePlatform(root: string, provisionerUrl: string, database: string): Promise<string> {
  const url = formatMysqlUrl({ ...parseMysqlUrl(provisionerUrl), database });
  return new Promise((resolve, reject) => {
    const child = spawn(path.join(root, 'node_modules', '.bin', 'prisma'), ['migrate', 'deploy', '--config', 'prisma/platform/prisma.config.ts'], {
      cwd: root, env: { ...process.env, PLATFORM_MIGRATE_URL: url }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr.on('data', (d: Buffer) => (out += d.toString()));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`platform migrate deploy failed: ${out.replaceAll(url, '<url>').slice(-2000)}`))));
  });
}
