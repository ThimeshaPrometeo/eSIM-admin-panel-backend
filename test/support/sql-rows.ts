// Inserts test rows by raw SQL, filling every NOT NULL column without a default with a harmless value, so
// constraint tests only name the columns they are about. Used with foreign key checks off where a test is
// about a CHECK or trigger, not about relations.
import type { Connection } from 'mariadb';

interface ColumnInfo {
  name: string;
  dataType: string;
  columnType: string;
  nullable: boolean;
  hasDefault: boolean;
  autoIncrement: boolean;
}

const columnCache = new Map<string, ColumnInfo[]>();

async function columns(conn: Connection, table: string): Promise<ColumnInfo[]> {
  const db = (await conn.query('SELECT DATABASE() AS db'))[0].db as string;
  const key = `${db}.${table}`;
  const cached = columnCache.get(key);
  if (cached) return cached;
  const rows = (await conn.query(
    `SELECT COLUMN_NAME AS name, DATA_TYPE AS dataType, COLUMN_TYPE AS columnType, IS_NULLABLE AS nullable,
            COLUMN_DEFAULT AS def, EXTRA AS extra
       FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION`,
    [db, table],
  )) as Array<Record<string, string | null>>;
  if (rows.length === 0) throw new Error(`No table ${key}`);
  const info = rows.map((r) => ({
    name: String(r.name),
    dataType: String(r.dataType),
    columnType: String(r.columnType),
    nullable: r.nullable === 'YES',
    hasDefault: r.def !== null,
    autoIncrement: String(r.extra ?? '').includes('auto_increment'),
  }));
  columnCache.set(key, info);
  return info;
}

function filler(col: ColumnInfo): unknown {
  switch (col.dataType) {
    case 'tinyint':
    case 'smallint':
    case 'mediumint':
    case 'int':
    case 'bigint':
      return 1;
    case 'decimal':
      return '1';
    case 'char':
    case 'varchar':
    case 'text':
    case 'mediumtext':
      return 'x';
    case 'enum': {
      const first = /^enum\('((?:[^']|'')*)'/.exec(col.columnType);
      if (!first?.[1]) throw new Error(`Cannot read enum values of ${col.name}`);
      return first[1];
    }
    case 'date':
      return '2026-01-01';
    case 'datetime':
    case 'timestamp':
      return '2026-01-01 00:00:00.000';
    case 'json':
      return '{}';
    case 'binary':
    case 'varbinary':
    case 'blob':
    case 'mediumblob':
      return Buffer.from([0]);
    default:
      throw new Error(`No filler for ${col.dataType} (${col.name})`);
  }
}

/** INSERT with the given values plus fillers; returns the insert ID (or 0 for tables without one). */
export async function insertRow(conn: Connection, table: string, values: Record<string, unknown>): Promise<number> {
  const cols = await columns(conn, table);
  const row: Record<string, unknown> = { ...values };
  for (const col of cols) {
    if (col.name in row || col.nullable || col.hasDefault || col.autoIncrement) continue;
    if (col.name === 'updated_at' || col.name === 'created_at') {
      row[col.name] = '2026-01-01 00:00:00.000';
      continue;
    }
    row[col.name] = filler(col);
  }
  for (const name of Object.keys(row)) {
    if (!cols.some((c) => c.name === name)) throw new Error(`${table} has no column ${name}`);
  }
  const names = Object.keys(row);
  const result = await conn.query(
    `INSERT INTO \`${table}\` (${names.map((n) => `\`${n}\``).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
    names.map((n) => row[n]),
  );
  return Number((result as { insertId?: number | bigint }).insertId ?? 0);
}

/** Resolves to the MySQL error number the statement failed with; throws if it succeeded. */
export async function sqlErrno(action: Promise<unknown>): Promise<number> {
  try {
    await action;
  } catch (err) {
    const errno = (err as { errno?: unknown }).errno;
    if (typeof errno === 'number') return errno;
    throw err;
  }
  throw new Error('Statement succeeded, but an error was expected');
}

export const ER_DUP_ENTRY = 1062;
export const ER_SIGNAL = 1644; // SIGNAL SQLSTATE '45000' from a trigger
export const ER_CHECK_VIOLATED = 3819;
export const ER_NO_REFERENCED_ROW = 1452;
export const ER_TABLEACCESS_DENIED = 1142;
export const ER_DBACCESS_DENIED = 1044;
