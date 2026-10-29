// A-DBTLS: MySQL 8 users authenticate with caching_sha2_password, whose first login needs TLS. Connections are
// always encrypted; the server certificate is verified when DB_TLS_CA_FILE is set (required in production).
import fs from 'node:fs';

export type TlsOptions = { ca: string; rejectUnauthorized: true } | { rejectUnauthorized: false };

export function mysqlTls(caFile: string | undefined): TlsOptions {
  return caFile ? { ca: fs.readFileSync(caFile, 'utf8'), rejectUnauthorized: true } : { rejectUnauthorized: false };
}

export interface MysqlAddress {
  host: string;
  port: number;
  user: string;
  password: string;
  database?: string;
}

export function parseMysqlUrl(url: string): MysqlAddress {
  const u = new URL(url);
  if (u.protocol !== 'mysql:') throw new Error('Database URLs must start with mysql://');
  const database = u.pathname.replace(/^\//, '');
  return {
    host: u.hostname,
    port: Number(u.port || 3306),
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    ...(database ? { database } : {}),
  };
}

export function formatMysqlUrl(a: MysqlAddress): string {
  const db = a.database ? `/${a.database}` : '';
  return `mysql://${encodeURIComponent(a.user)}:${encodeURIComponent(a.password)}@${a.host}:${a.port}${db}`;
}
