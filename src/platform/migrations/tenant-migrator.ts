// Applies tenant migrations to one database with Prisma Migrate (architecture §14.5). The URL goes to the child
// process through its environment, never the command line, and is never logged.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import mariadb, { type Connection } from 'mariadb';
import { formatMysqlUrl, mysqlTls, parseMysqlUrl } from '../../prisma/db-tls';


function repoRoot(): string {
  // Works from src/ (ts-jest) and from dist/src/ (compiled scripts).
  let dir = __dirname;
  while (!fs.existsSync(path.join(dir, 'prisma', 'tenant', 'migrations'))) {
    const up = path.dirname(dir);
    if (up === dir) throw new Error('prisma/tenant/migrations not found');
    dir = up;
  }
  return dir;
}

export interface TenantDbStatus {
  ok: boolean;
  applied: string[];
  problem?: string;
}

export class TenantMigrator {
  readonly root = repoRoot();

  constructor(private readonly provisionerUrl: string, private readonly tlsCaFile: string | undefined) {}

  migrationNames(): string[] {
    const dir = path.join(this.root, 'prisma', 'tenant', 'migrations');
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  }

  target(): string {
    const names = this.migrationNames();
    return names[names.length - 1]!;
  }

  /** Read-only: the database's migration history must be a clean prefix of ours. */
  async status(dbName: string): Promise<TenantDbStatus> {
    const a = parseMysqlUrl(this.provisionerUrl);
    let conn: Connection | undefined;
    try {
      conn = await mariadb.createConnection({ host: a.host, port: a.port, user: a.user, password: a.password, database: dbName, ssl: mysqlTls(this.tlsCaFile) });
      const exists = await conn.query("SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '_prisma_migrations'");
      if (Number((exists as Array<{ n: number | bigint }>)[0]!.n) === 0) return { ok: true, applied: [] };
      const rows = (await conn.query('SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations ORDER BY migration_name')) as Array<{ migration_name: string; finished_at: Date | null; rolled_back_at: Date | null }>;
      const unfinished = rows.filter((r) => !r.finished_at && !r.rolled_back_at).map((r) => r.migration_name);
      if (unfinished.length) return { ok: false, applied: [], problem: `failed or unfinished migration: ${unfinished.join(', ')}` };
      const applied = rows.filter((r) => r.finished_at && !r.rolled_back_at).map((r) => r.migration_name);
      const known = new Set(this.migrationNames());
      const unexpected = applied.filter((n) => !known.has(n));
      if (unexpected.length) return { ok: false, applied, problem: `unexpected history: ${unexpected.join(', ')}` };
      return { ok: true, applied };
    } catch (err) {
      return { ok: false, applied: [], problem: `unreachable: ${(err as Error).message.split('\n')[0]}` };
    } finally {
      await conn?.end().catch(() => undefined);
    }
  }

  async deploy(dbName: string): Promise<{ applied: string[] }> {
    const before = await this.status(dbName);
    if (!before.ok) throw new Error(before.problem);
    const url = formatMysqlUrl({ ...parseMysqlUrl(this.provisionerUrl), database: dbName });
    const output = await new Promise<string>((resolve, reject) => {
      const child = spawn(path.join(this.root, 'node_modules', '.bin', 'prisma'), ['migrate', 'deploy', '--config', 'prisma/tenant/prisma.config.ts'], {
        cwd: this.root, env: { ...process.env, TENANT_MIGRATE_URL: url }, stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      child.stdout.on('data', (d: Buffer) => (out += d.toString()));
      child.stderr.on('data', (d: Buffer) => (out += d.toString()));
      child.on('error', reject);
      child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`prisma migrate deploy failed (${code}): ${out.replaceAll(url, '<url>').slice(-2000)}`))));
    });
    void output;
    const after = await this.status(dbName);
    if (!after.ok) throw new Error(after.problem);
    return { applied: after.applied.filter((n) => !before.applied.includes(n)) };
  }
}
