// Global setup for the db suites: MySQL must be reachable, and the full-design tenant schema (all phases)
// is turned into a client and DDL under test/generated/ (git-ignored) for the verification suite (D43).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { connect, parseMysqlUrl, prisma, provisionerUrl, ROOT, urlFor } from './mysql';

const GENERATED = path.join(ROOT, 'test', 'generated');

export default async function globalSetup(): Promise<void> {
  try {
    const conn = await connect();
    await conn.end();
  } catch (err) {
    throw new Error(`MySQL is not reachable (${(err as Error).message}). Start it with: npm run db:up`);
  }

  fs.mkdirSync(GENERATED, { recursive: true });
  const schema = path.join(GENERATED, 'schema-full.prisma');
  execFileSync(process.execPath, [
    path.join(ROOT, 'scripts', 'build-tenant-schema.js'), '5',
    '--out', schema, '--client-output', path.join(GENERATED, 'tenant-full'),
  ], { stdio: 'pipe' });

  const env = { TENANT_MIGRATE_URL: urlFor(parseMysqlUrl(provisionerUrl()), 'esimverify_unused') };
  const generate = prisma(['generate', '--schema', schema], env);
  if (generate.status !== 0) throw new Error(`prisma generate failed:\n${generate.output}`);
  const ddl = path.join(GENERATED, 'full.sql');
  const diff = prisma(['migrate', 'diff', '--config', 'prisma/tenant/prisma.config.ts', '--from-empty',
    '--to-schema', schema, '--script', '-o', ddl], env);
  if (diff.status !== 0 || !fs.readFileSync(ddl, 'utf8').includes('CREATE TABLE')) {
    throw new Error(`prisma migrate diff produced no DDL:\n${diff.output}`);
  }
}
