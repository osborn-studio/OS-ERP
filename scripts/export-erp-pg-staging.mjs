/**
 * ============================================================================
 * 文件标识：scripts/export-erp-pg-staging.mjs ｜ ERP 快照到 PostgreSQL 关系型暂存区
 * ============================================================================
 * 【职责】从隔离的 SQLite 完整快照导出原表、主键、类型及有序行，保留重建和核验的信息。
 * 暂存数据包含账号散列和原始业务记录，仅交给有权限的迁移程序。
 */
import Database from 'better-sqlite3'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: {
  'data-dir': { type: 'string' }, out: { type: 'string' }, 'include-apparel': { type: 'boolean' }
} })
const accounts = values['include-apparel'] ? ['cosmetic', 'food', 'apparel'] : ['cosmetic', 'food']
const batchId = randomUUID()
const emptyDigest = createHash('sha256').digest('hex')
const rowBatchSize = 128
const repoRoot = fs.realpathSync(fileURLToPath(new URL('../', import.meta.url)))
const names = [
  'erp_migration_batches', 'erp_migration_account_sets', 'erp_migration_sqlite_objects',
  'erp_migration_sqlite_tables', 'erp_migration_sqlite_columns', 'erp_migration_sqlite_rows'
]

const ddl = `BEGIN;
SET LOCAL standard_conforming_strings = on;
CREATE TABLE IF NOT EXISTS erp_migration_batches (
  batch_id uuid PRIMARY KEY
);
CREATE TABLE IF NOT EXISTS erp_migration_account_sets (
  batch_id uuid NOT NULL REFERENCES erp_migration_batches (batch_id),
  account_set text NOT NULL CHECK (account_set IN ('cosmetic', 'food', 'apparel')),
  source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
  source_size bigint NOT NULL CHECK (source_size > 0),
  runtime_mode text NOT NULL CHECK (runtime_mode IN ('production', 'demo', 'test')),
  encoding text NOT NULL,
  user_version bigint NOT NULL,
  application_id bigint NOT NULL,
  schema_version bigint NOT NULL,
  page_size bigint NOT NULL,
  PRIMARY KEY (batch_id, account_set)
);
CREATE TABLE IF NOT EXISTS erp_migration_sqlite_objects (
  batch_id uuid NOT NULL,
  account_set text NOT NULL,
  ordinal bigint NOT NULL CHECK (ordinal > 0),
  source_rowid bigint NOT NULL,
  object_type text NOT NULL,
  object_name text NOT NULL,
  table_name text NOT NULL,
  root_page bigint NOT NULL,
  sql_base64 text,
  PRIMARY KEY (batch_id, account_set, ordinal),
  FOREIGN KEY (batch_id, account_set) REFERENCES erp_migration_account_sets (batch_id, account_set)
);
CREATE TABLE IF NOT EXISTS erp_migration_sqlite_tables (
  batch_id uuid NOT NULL,
  account_set text NOT NULL,
  table_name text NOT NULL,
  table_kind text NOT NULL CHECK (table_kind IN ('table', 'view', 'virtual', 'shadow')),
  column_count integer NOT NULL,
  without_rowid boolean NOT NULL,
  strict_mode boolean NOT NULL,
  rowid_captured boolean NOT NULL,
  payload_count bigint NOT NULL DEFAULT 0 CHECK (payload_count >= 0),
  payload_sha256 text NOT NULL DEFAULT '${emptyDigest}' CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (batch_id, account_set, table_name),
  FOREIGN KEY (batch_id, account_set) REFERENCES erp_migration_account_sets (batch_id, account_set)
);
CREATE TABLE IF NOT EXISTS erp_migration_sqlite_columns (
  batch_id uuid NOT NULL,
  account_set text NOT NULL,
  table_name text NOT NULL,
  column_id integer NOT NULL,
  column_name text NOT NULL,
  declared_type text NOT NULL,
  not_null boolean NOT NULL,
  default_base64 text,
  primary_key_rank integer NOT NULL,
  hidden_kind integer NOT NULL,
  PRIMARY KEY (batch_id, account_set, table_name, column_id),
  FOREIGN KEY (batch_id, account_set, table_name) REFERENCES erp_migration_sqlite_tables (batch_id, account_set, table_name)
);
CREATE TABLE IF NOT EXISTS erp_migration_sqlite_rows (
  batch_id uuid NOT NULL,
  account_set text NOT NULL,
  table_name text NOT NULL,
  ordinal bigint NOT NULL CHECK (ordinal > 0),
  source_rowid bigint,
  cells_json text NOT NULL CHECK (jsonb_typeof(cells_json::jsonb) = 'array'),
  PRIMARY KEY (batch_id, account_set, table_name, ordinal),
  UNIQUE (batch_id, account_set, table_name, source_rowid),
  FOREIGN KEY (batch_id, account_set, table_name) REFERENCES erp_migration_sqlite_tables (batch_id, account_set, table_name)
);
REVOKE ALL PRIVILEGES ON TABLE ${names.join(', ')} FROM PUBLIC;
DO $erp_access$
DECLARE
  api_role name;
  table_name text;
BEGIN
  FOR api_role IN
    SELECT rolname FROM pg_catalog.pg_roles WHERE rolname IN ('anon', 'authenticated')
  LOOP
    FOREACH table_name IN ARRAY ARRAY[${names.map(name => `'${name}'`).join(', ')}]
    LOOP
      EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE %I.%I FROM %I', current_schema(), table_name, api_role);
    END LOOP;
  END LOOP;
END;
$erp_access$;
`;

function sqlValue(value) {
  if (value === null) return 'NULL'
  if (typeof value === 'bigint' || Number.isSafeInteger(value)) return String(value)
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
  if (typeof value !== 'string' || value.includes('\0')) throw new Error('Unsupported SQL metadata value')
  return `'${value.replaceAll("'", "''")}'`
}

function insert(write, table, fields, rows) {
  if (!rows.length) return
  const tuples = rows.map(row => `(${row.map(sqlValue).join(', ')})`)
  write(`INSERT INTO ${table} (${fields.join(', ')}) VALUES\n${tuples.join(',\n')};\n`)
}

function identifier(name) {
  return `"${name.replaceAll('"', '""')}"`
}

function asBase64(value) {
  return value === null ? null : value.toString('base64')
}

function encodeCell(type, value) {
  switch (type) {
    case 'null': return [type, null]
    case 'integer': return [type, value.toString()]
    case 'real': {
      const buffer = Buffer.allocUnsafe(8)
      buffer.writeDoubleBE(value)
      return [type, buffer.toString('hex')]
    }
    case 'text':
    case 'blob': return [type, asBase64(value)]
    default: throw new Error(`Unsupported SQLite storage class: ${type}`)
  }
}

function verifySnapshotFile(file) {
  const stat = fs.lstatSync(file, { bigint: true })
  if (!stat.isFile() || stat.nlink !== 1n || stat.size === 0n) throw new Error('Snapshot must be an independent regular SQLite file')
  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (fs.existsSync(file + suffix)) throw new Error('Snapshot has journal sidecars; create an isolated SQLite backup first')
  }
  return stat
}

function readSnapshot(file) {
  const before = verifySnapshotFile(file)
  const bytes = fs.readFileSync(file)
  const after = verifySnapshotFile(file)
  for (const key of ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs']) {
    if (before[key] !== after[key]) throw new Error('Snapshot changed while being read')
  }
  if (BigInt(bytes.length) !== before.size || bytes.length < 100 || bytes.subarray(0, 16).toString('binary') !== 'SQLite format 3\0') {
    throw new Error('Not a complete SQLite snapshot')
  }
  const digest = createHash('sha256').update(bytes).digest('hex')
  // sqlite3_deserialize cannot open a WAL-mode buffer. The independent backup has no WAL
  // state left to replay, so change only its in-memory journal header, after hashing it.
  // See https://sqlite.org/c3ref/deserialize.html.
  if (bytes[18] === 2 && bytes[19] === 2) {
    bytes[18] = 1
    bytes[19] = 1
  }
  const db = new Database(bytes, { readonly: true })
  return { db, size: before.size, digest, identity: `${before.dev}:${before.ino}` }
}

function columnInfo(db, name) {
  return db.prepare(`SELECT cid, name, type, "notnull" AS not_null,
    CAST(dflt_value AS BLOB) AS default_bytes, pk, hidden
    FROM pragma_table_xinfo(?, 'main') ORDER BY cid`).all(name)
}

function sourceRowId(table, columns) {
  if (table.wr === 1 || table.type === 'view') return null
  const occupied = new Set(columns.map(column => column.name.toLowerCase()))
  const name = ['rowid', '_rowid_', 'oid'].find(alias => !occupied.has(alias))
  if (!name) throw new Error(`Cannot capture rowid for SQLite table ${table.name}`)
  return identifier(name)
}

function writeRows(db, write, scope, table, columns, rowid) {
  const fields = columns.filter(column => column.hidden !== 1).map(column => identifier(column.name))
  const select = fields.flatMap(q => [`typeof(${q})`, `CASE WHEN typeof(${q}) = 'text' THEN CAST(${q} AS BLOB) ELSE ${q} END`])
  if (rowid) select.unshift(rowid)
  const order = rowid ?? columns.filter(column => column.pk > 0).sort((a, b) => a.pk - b.pk).map(column => identifier(column.name)).join(', ')
  if (!order || !select.length) throw new Error(`Cannot determine stable row order for SQLite table ${table.name}`)
  const statement = db.prepare(`SELECT ${select.join(', ')} FROM main.${identifier(table.name)} ORDER BY ${order}`)
  const digest = createHash('sha256')
  let ordinal = 0
  let rows = []
  const rowFields = ['batch_id', 'account_set', 'table_name', 'ordinal', 'source_rowid', 'cells_json']
  for (const source of statement.safeIntegers(true).raw(true).iterate()) {
    const originalRowid = rowid ? source[0] : null
    const cells = []
    for (let pos = rowid ? 1 : 0; pos < source.length; pos += 2) {
      cells.push(encodeCell(source[pos], source[pos + 1]))
    }
    const serialized = JSON.stringify(cells)
    ordinal += 1
    digest.update(`${ordinal}:${originalRowid ?? ''}:${serialized}\n`)
    rows.push([...scope, ordinal, originalRowid, serialized])
    if (rows.length === rowBatchSize) {
      insert(write, 'erp_migration_sqlite_rows', rowFields, rows)
      rows = []
    }
  }
  insert(write, 'erp_migration_sqlite_rows', rowFields, rows)
  const condition = scope.map((value, i) => `${rowFields[i]} = ${sqlValue(value)}`).join(' AND ')
  write(`UPDATE erp_migration_sqlite_tables SET payload_count = ${ordinal}, payload_sha256 = ${sqlValue(digest.digest('hex'))} WHERE ${condition};\n`)
  return ordinal
}

function pragma(db, key) {
  return db.pragma(key, { simple: true })
}

function exportAccount(write, accountSet, snapshot) {
  const { db, digest, size } = snapshot
  if (pragma(db, 'integrity_check') !== 'ok' || db.pragma('foreign_key_check').length) {
    throw new Error(`SQLite integrity or foreign-key check failed for ${accountSet}`)
  }
  const mode = db.prepare('SELECT mode FROM os_egp_runtime WHERE id = 1').pluck().get()
  if (!['production', 'demo', 'test'].includes(mode)) throw new Error(`Invalid ERP runtime marker for ${accountSet}`)
  const scope = [batchId, accountSet]
  insert(write, 'erp_migration_account_sets', [
    'batch_id', 'account_set', 'source_sha256', 'source_size', 'runtime_mode',
    'encoding', 'user_version', 'application_id', 'schema_version', 'page_size'
  ], [[...scope, digest, size, mode, ...['encoding', 'user_version', 'application_id', 'schema_version', 'page_size'].map(key => pragma(db, key))]])

  const objects = db.prepare(`SELECT rowid AS source_rowid, type, name, tbl_name, rootpage, CAST(sql AS BLOB) AS sql_bytes
    FROM main.sqlite_schema ORDER BY rowid`).safeIntegers(true).all()
  insert(write, 'erp_migration_sqlite_objects', [
    'batch_id', 'account_set', 'ordinal', 'source_rowid', 'object_type', 'object_name', 'table_name', 'root_page', 'sql_base64'
  ], objects.map((object, index) => [
    ...scope, index + 1, object.source_rowid, object.type, object.name, object.tbl_name, object.rootpage, asBase64(object.sql_bytes)
  ]))
  const tables = db.prepare(`SELECT name, type, ncol, wr, strict FROM pragma_table_list
    WHERE "schema" = 'main' AND name <> 'sqlite_schema' ORDER BY name COLLATE BINARY`).all()
  let rowCount = 0
  for (const table of tables) {
    const tableScope = [...scope, table.name]
    const columns = columnInfo(db, table.name)
    const rowid = sourceRowId(table, columns)
    insert(write, 'erp_migration_sqlite_tables', [
      'batch_id', 'account_set', 'table_name', 'table_kind', 'column_count', 'without_rowid', 'strict_mode', 'rowid_captured'
    ], [[...tableScope, table.type, table.ncol, table.wr === 1, table.strict === 1, rowid !== null]])
    insert(write, 'erp_migration_sqlite_columns', [
      'batch_id', 'account_set', 'table_name', 'column_id', 'column_name', 'declared_type', 'not_null',
      'default_base64', 'primary_key_rank', 'hidden_kind'
    ], columns.map(column => [
      ...tableScope, column.cid, column.name, column.type, column.not_null === 1,
      asBase64(column.default_bytes), column.pk, column.hidden
    ]))
    if (table.type !== 'view') rowCount += writeRows(db, write, tableScope, table, columns, rowid)
  }
  return { accountSet, tableCount: tables.length, schemaObjectCount: objects.length, rowCount, sourceSha256: digest }
}

function writeFile(dataDir, output) {
  if (!path.isAbsolute(dataDir ?? '') || !path.isAbsolute(output ?? '')) {
    throw new Error('Usage: node scripts/export-erp-pg-staging.mjs --data-dir <absolute snapshot directory> --out <new absolute SQL file> [--include-apparel]')
  }
  const source = fs.realpathSync(dataDir)
  const outputParent = fs.realpathSync(path.dirname(output))
  const target = path.join(outputParent, path.basename(output))
  if (source === path.join(repoRoot, 'data')) throw new Error('Use a private backup snapshot, not repository data/')
  if (outputParent === source || outputParent.startsWith(source + path.sep)) {
    throw new Error('SQL output must be outside the snapshot directory')
  }
  if (outputParent === repoRoot || outputParent.startsWith(repoRoot + path.sep)) {
    throw new Error('SQL output must be outside the repository')
  }
  if (fs.existsSync(target)) throw new Error('Output already exists')
  const temp = fs.mkdtempSync(path.join(outputParent, '.erp-pg-export-'))
  const staged = path.join(temp, 'transfer.sql')
  const summaries = []
  const seen = new Set()
  let fd
  try {
    fd = fs.openSync(staged, 'wx', 0o600)
    const write = text => fs.writeFileSync(fd, text, 'utf8')
    write(ddl)
    insert(write, 'erp_migration_batches', ['batch_id'], [[batchId]])
    for (const account of accounts) {
      const snapshot = readSnapshot(path.join(source, `gml_${account}.db`))
      try {
        if (seen.has(snapshot.identity)) throw new Error('Account sets must use distinct snapshots')
        seen.add(snapshot.identity)
        summaries.push(exportAccount(write, account, snapshot))
      } finally {
        snapshot.db.close()
      }
    }
    write('COMMIT;\n')
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    fd = undefined
    fs.linkSync(staged, target)
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
    fs.rmSync(temp, { recursive: true, force: true })
  }
  return { batchId, accounts: summaries }
}

try {
  const report = writeFile(values['data-dir'], values.out)
  process.stdout.write(`${JSON.stringify(report)}\n`)
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
