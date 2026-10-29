// Provisioner-account DDL (schema-platform.md §3.2). The ONE place where SQL text is built from identifiers:
// database and user names can't be bound as parameters. Every identifier is checked against a strict pattern
// and passwords are hex from crypto.randomBytes, so nothing user-supplied reaches these strings.
import mariadb, { type Connection } from 'mariadb';
import { mysqlTls, parseMysqlUrl } from '../../prisma/db-tls';

const TENANT_NAME = /^[a-z][a-z0-9]{0,12}_t_[0-9]{1,10}$/;
const PLATFORM_NAME = /^[a-z][a-z0-9_]{0,31}$/;
const HOST = /^(%|[a-zA-Z0-9.%_-]{1,60})$/;
const HEX_PASSWORD = /^[0-9a-f]{32,128}$/;

function ident(name: string, kind: 'tenant' | 'platform'): string {
  if (!(kind === 'tenant' ? TENANT_NAME : PLATFORM_NAME).test(name)) throw new Error(`Refusing unsafe ${kind} identifier`);
  return name;
}

export class MysqlAdmin {
  private constructor(private readonly conn: Connection) {}

  static async connect(provisionerUrl: string, tlsCaFile: string | undefined): Promise<MysqlAdmin> {
    const a = parseMysqlUrl(provisionerUrl);
    const conn = await mariadb.createConnection({ host: a.host, port: a.port, user: a.user, password: a.password, ssl: mysqlTls(tlsCaFile) });
    return new MysqlAdmin(conn);
  }

  async close(): Promise<void> {
    await this.conn.end();
  }

  async databaseExists(name: string): Promise<boolean> {
    const rows = await this.conn.query('SELECT 1 FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?', [name]);
    return (rows as unknown[]).length > 0;
  }

  async createDatabase(name: string, kind: 'tenant' | 'platform'): Promise<void> {
    await this.conn.query(`CREATE DATABASE IF NOT EXISTS \`${ident(name, kind)}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  }

  /** Creates the user (or resets its password) and grants DML on its own database only (A41). */
  async ensureDmlUser(user: string, host: string, password: string, database: string, kind: 'tenant' | 'platform'): Promise<void> {
    if (!HOST.test(host)) throw new Error('Refusing unsafe host pattern');
    if (kind === 'tenant' && !HEX_PASSWORD.test(password)) throw new Error('Tenant passwords must be random hex');
    if (password.includes("'") || password.includes('\\')) throw new Error('Refusing unsafe password');
    const u = ident(user, kind);
    const db = ident(database, kind);
    await this.conn.query(`CREATE USER IF NOT EXISTS '${u}'@'${host}' IDENTIFIED BY '${password}'`);
    await this.conn.query(`ALTER USER '${u}'@'${host}' IDENTIFIED BY '${password}'`);
    await this.conn.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON \`${db}\`.* TO '${u}'@'${host}'`);
  }

  async dropTenant(name: string, host: string): Promise<void> {
    if (!HOST.test(host)) throw new Error('Refusing unsafe host pattern');
    const n = ident(name, 'tenant');
    await this.conn.query(`DROP DATABASE IF EXISTS \`${n}\``);
    await this.conn.query(`DROP USER IF EXISTS '${n}'@'${host}'`);
  }
}
