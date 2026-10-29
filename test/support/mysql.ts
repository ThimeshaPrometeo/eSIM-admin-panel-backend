// Helpers for suites that need the local MySQL (npm run db:up). Only the provisioner account is used here;
// it is the local Docker account (docker-compose.yml), never a hosted one.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import mariadb from 'mariadb';

export const ROOT = path.join(__dirname, '..', '..');

export interface DbAddress {
  host: string;
  port: number;
  user: string;
  password: string;
}

export function provisionerUrl(): string {
  return process.env.TEST_MYSQL_PROVISIONER_URL ?? 'mysql://esim_provisioner:localprovisioner@127.0.0.1:3306';
}

export function parseMysqlUrl(url: string): DbAddress {
  const u = new URL(url);
  return {
    host: u.hostname,
    port: Number(u.port || 3306),
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
  };
}

export function urlFor(address: DbAddress, database: string): string {
  return `mysql://${encodeURIComponent(address.user)}:${encodeURIComponent(address.password)}@${address.host}:${address.port}/${database}`;
}

// MySQL 8 users authenticate with caching_sha2_password, whose first login needs TLS (A-DBTLS). The local
// server's certificate is self-signed, so tests encrypt without verifying it.
export const TEST_TLS = { rejectUnauthorized: false } as const;

export async function connect(database?: string, address: DbAddress = parseMysqlUrl(provisionerUrl())) {
  return mariadb.createConnection({
    ...address,
    ssl: TEST_TLS,
    ...(database ? { database } : {}),
    multipleStatements: true,
    bigIntAsNumber: true,
    decimalAsNumber: false,
  });
}

const SAFE_NAME = /^esim(verify|test)_[a-z0-9_]{1,40}$/;

/** Drops and recreates a scratch database. Only names starting with esimverify_ / esimtest_ are allowed. */
export async function recreateDatabase(name: string): Promise<void> {
  if (!SAFE_NAME.test(name)) throw new Error(`Refusing to recreate ${name}: not a scratch database name`);
  const conn = await connect();
  try {
    await conn.query(`DROP DATABASE IF EXISTS \`${name}\``);
    await conn.query(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  } finally {
    await conn.end();
  }
}

export async function dropDatabase(name: string): Promise<void> {
  if (!SAFE_NAME.test(name)) throw new Error(`Refusing to drop ${name}: not a scratch database name`);
  const conn = await connect();
  try {
    await conn.query(`DROP DATABASE IF EXISTS \`${name}\``);
  } finally {
    await conn.end();
  }
}

export async function execScript(database: string, sql: string): Promise<void> {
  const conn = await connect(database);
  try {
    await conn.query(sql);
  } finally {
    await conn.end();
  }
}

/** Runs the Prisma CLI with extra environment (URLs go through the environment, never the command line). */
export function prisma(args: string[], env: Record<string, string>): { status: number; output: string } {
  const result = spawnSync(path.join(ROOT, 'node_modules', '.bin', 'prisma'), args, {
    cwd: ROOT,
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
  return { status: result.status ?? 1, output: `${result.stdout}\n${result.stderr}` };
}

/** The MySQL error number inside a driver or Prisma error, if any. */
export function mysqlErrno(err: unknown): number | undefined {
  const seen = new Set<unknown>();
  let current: unknown = err;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const o = current as Record<string, unknown>;
    if (typeof o.errno === 'number') return o.errno;
    const text = typeof o.message === 'string' ? o.message : '';
    const m = /\b(?:errno|code)[:= ]\s*(\d{4})\b/i.exec(text) ?? /\((\d{4})\)/.exec(text) ?? /\b(3819|1644|1142|1044|1213|1205|1062|1452)\b/.exec(text);
    if (m) return Number(m[1]);
    current = o.cause ?? o.meta;
  }
  return undefined;
}
