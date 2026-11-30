/**
 * ============================================================================
 * 文件标识：scripts/verify-erp-pg-staging.mjs ｜ 独立核验 PostgreSQL 暂存批次和 SQLite 备份
 * ============================================================================
 * 【职责】读取原始备份，在 PostgreSQL 只读事务内计算载荷摘要。标准输出仅含汇总计数。
 * 【入口】node scripts/verify-erp-pg-staging.mjs --data-dir /absolute/snapshot --batch-id UUID --schema SCHEMA
 * PostgreSQL 连接使用 psql / libpq 配置，可用 --psql 指定 psql 的绝对路径。
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import Database from 'better-sqlite3'

const CHUNK_ROWS = 1024
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i
const SCHEMA = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/
const ACCOUNTS = ['cosmetic', 'food', 'apparel']
const identifier = name => `"${name.replaceAll('"', '""')}"`
const hasher = () => createHash('sha256')

class VerificationError extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}

function requireCondition(condition, code) {
  if (!condition) throw new VerificationError(code)
}

function configuredOptions() {
  let values
  try {
    ({ values } = parseArgs({ options: {
      'data-dir': { type: 'string' },
      'batch-id': { type: 'string' },
      schema: { type: 'string' },
      psql: { type: 'string' },
      'include-apparel': { type: 'boolean', default: false }
    } }))
  } catch {
    throw new VerificationError('INVALID_ARGUMENTS')
  }
  requireCondition(
    values['data-dir'] && path.isAbsolute(values['data-dir']) &&
    UUID.test(values['batch-id'] || '') && SCHEMA.test(values.schema || '') &&
    (!values.psql || path.isAbsolute(values.psql)),
    'INVALID_ARGUMENTS'
  )
  return values
}

function pgManifest({ psql = 'psql', schema, 'batch-id': batchId }) {
  const record = spec => {
    const { table, kind, columns, extra = '' } = spec
    return `SELECT json_build_array('${kind}', ${columns})::text
      FROM ${identifier(schema)}.${identifier(`erp_migration_${table}`)}
      WHERE batch_id = '${batchId}'::uuid ${extra};`
  }
  const specs = [
    { table: 'batches', kind: 'batch', columns: 'batch_id::text' },
    { table: 'account_sets', kind: 'account', columns: `account_set, source_sha256, source_size::text, encoding,
        user_version, application_id, schema_version, page_size, runtime_mode` },
    { table: 'sqlite_objects', kind: 'object', columns: `account_set, ordinal::text, source_rowid::text,
        object_type, object_name, table_name, root_page::text, sql_base64` },
    { table: 'sqlite_tables', kind: 'table', columns: `account_set, table_name, table_kind, column_count,
        without_rowid, strict_mode, rowid_captured, payload_count::text, payload_sha256` },
    { table: 'sqlite_columns', kind: 'column', columns: `account_set, table_name, column_id, column_name,
        declared_type, not_null, default_base64, primary_key_rank, hidden_kind` },
    { table: 'sqlite_rows', kind: 'chunk', columns: `account_set, table_name, ((ordinal-1)/${CHUNK_ROWS})::text,
        count(*)::int, encode(sha256(convert_to(string_agg(ordinal::text || ':' ||
          coalesce(source_rowid::text, '') || ':' || cells_json || E'\\n', '' ORDER BY ordinal), 'UTF8')), 'hex')`,
      extra: `GROUP BY account_set, table_name, ((ordinal-1)/${CHUNK_ROWS})` }
  ]
  const input = `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\nSET LOCAL statement_timeout = '90s';\nSET LOCAL search_path = pg_catalog;\n${specs.map(record).join('\n')}\nROLLBACK;\n`
  const result = spawnSync(psql, ['-X', '-q', '-t', '-A', '-w', '--set=ON_ERROR_STOP=1'], {
    input, encoding: 'utf8', timeout: 100_000, maxBuffer: 48 * 1024 * 1024, env: { ...process.env, PGCLIENTENCODING: 'UTF8' }
  })
  requireCondition(result.status === 0 && !result.error, 'PG_READ_ONLY_QUERY_FAILED')
  try {
    return result.stdout.trim().split('\n').filter(Boolean).map(JSON.parse)
  } catch {
    throw new VerificationError('PG_MANIFEST_INVALID')
  }
}

function manifestKey(record) {
  const width = { batch: 2, account: 2, object: 3, table: 3, column: 4, chunk: 4 }[record[0]]
  requireCondition(width, 'PG_MANIFEST_INVALID')
  return JSON.stringify(record.slice(0, width))
}

function checkRecords(targetRecords) {
  const manifest = new Map()
  for (const record of targetRecords) {
    const key = manifestKey(record)
    requireCondition(!manifest.has(key), 'PG_MANIFEST_DUPLICATE')
    manifest.set(key, record)
  }
  return {
    expect(record) {
      const key = manifestKey(record)
      const found = manifest.get(key)
      requireCondition(found && JSON.stringify(found) === JSON.stringify(record), {
        batch: 'BATCH_NOT_FOUND', account: 'ACCOUNT_METADATA_MISMATCH', object: 'SCHEMA_OBJECT_MISMATCH',
        table: 'TABLE_METADATA_OR_PAYLOAD_MISMATCH', column: 'COLUMN_METADATA_MISMATCH', chunk: 'ROW_CHUNK_DIGEST_MISMATCH'
      }[record[0]])
      manifest.delete(key)
    },
    finish() { requireCondition(manifest.size === 0, 'PG_UNEXPECTED_STAGED_RECORDS') }
  }
}

function canonicalCell(type, value) {
  switch (type) {
    case 'null': return [type, null]
    case 'integer': return [type, value.toString()]
    case 'real': {
      const bytes = Buffer.alloc(8)
      bytes.writeDoubleBE(value)
      return [type, bytes.toString('hex')]
    }
    case 'text':
    case 'blob': return [type, value.toString('base64')]
    default: throw new VerificationError('SOURCE_STORAGE_TYPE_INVALID')
  }
}

function rowidAndOrder(table, columns) {
  const names = new Set(columns.map(({ name }) => name.toLowerCase()))
  const rowid = !table.wr && ['rowid', '_rowid_', 'oid'].find(name => !names.has(name))
  const primary = columns.filter(({ pk }) => pk > 0).sort((a, b) => a.pk - b.pk).map(({ name }) => identifier(name))
  return { rowid: rowid || null, order: rowid ? [identifier(rowid)] : primary }
}

function checkRows(db, account, table, columns, manifest) {
  const digest = hasher()
  let total = 0
  const { rowid, order } = rowidAndOrder(table, columns)
  if (table.type === 'view') return { count: 0, digest: digest.digest('hex'), rowid: false }
  requireCondition(order.length > 0, 'SOURCE_ROW_ORDER_UNVERIFIABLE')
  const visible = columns.filter(({ hidden }) => hidden !== 1)
  const select = visible.flatMap(({ name }) => {
    const field = identifier(name)
    return [`typeof(${field})`, `CASE WHEN typeof(${field}) = 'text' THEN CAST(${field} AS BLOB) ELSE ${field} END`]
  })
  const projection = [rowid ? identifier(rowid) : 'NULL', ...select]
  const scan = db.prepare(`SELECT ${projection.join(', ')} FROM main.${identifier(table.name)}
    ORDER BY ${order.join(', ')}`).raw().safeIntegers()
  let chunkNo = 0
  let chunkRows = 0
  let chunk = hasher()
  const finishChunk = () => {
    manifest.expect(['chunk', account, table.name, String(chunkNo), chunkRows, chunk.digest('hex')])
    chunkNo += 1
    chunkRows = 0
    chunk = hasher()
  }
  for (const [nativeId, ...payload] of scan.iterate()) {
    const fields = visible.map((_, index) => canonicalCell(payload[index * 2], payload[index * 2 + 1]))
    total += 1
    chunkRows += 1
    const line = `${total}:${nativeId ?? ''}:${JSON.stringify(fields)}\n`
    digest.update(line)
    chunk.update(line)
    if (chunkRows === CHUNK_ROWS) finishChunk()
  }
  if (chunkRows) finishChunk()
  return { count: total, digest: digest.digest('hex'), rowid: Boolean(rowid) }
}

function b64(bytes) {
  return bytes === null ? null : bytes.toString('base64')
}

function assertNoSidecars(file) {
  requireCondition(['-wal', '-shm', '-journal'].every(suffix => !fs.existsSync(file + suffix)),
    'SOURCE_REQUIRES_CONSOLIDATED_SNAPSHOT')
}

function inspectSnapshot(dataDir, account, manifest, identities) {
  const file = path.join(dataDir, `gml_${account}.db`)
  const stat = fs.lstatSync(file, { bigint: true })
  const inode = `${stat.dev}:${stat.ino}`
  requireCondition(stat.isFile() && stat.nlink === 1n && !identities.has(inode), 'SOURCE_IDENTITY_INVALID')
  assertNoSidecars(file)
  identities.add(inode)
  const bytes = fs.readFileSync(file)
  requireCondition(BigInt(bytes.length) === stat.size && bytes.length >= 100 &&
    bytes.subarray(0, 16).equals(Buffer.from('SQLite format 3\0')), 'SOURCE_SNAPSHOT_INVALID')
  const sourceHash = hasher().update(bytes).digest('hex')
  // sqlite3_deserialize requires rollback journal header bytes when no WAL is attached.
  // Change only the in-memory buffer after hashing, leaving the backup and sidecars untouched.
  if (bytes[18] === 2 && bytes[19] === 2) {
    bytes[18] = 1
    bytes[19] = 1
  }
  const db = new Database(bytes, { readonly: true })
  const result = { tables: 0, objects: 0, rows: 0 }
  try {
    db.pragma('query_only = ON')
    db.exec('BEGIN')
    requireCondition(db.pragma('integrity_check', { simple: true }) === 'ok' && !db.pragma('foreign_key_check').length,
      'SOURCE_INTEGRITY_FAILED')
    manifest.expect(['account', account, sourceHash, String(stat.size),
      ...['encoding', 'user_version', 'application_id', 'schema_version', 'page_size'].map(name => db.pragma(name, { simple: true })),
      db.prepare('SELECT mode FROM main.os_egp_runtime WHERE id = 1').get()?.mode])
    const objects = db.prepare(`SELECT rowid AS native_id, type, name, tbl_name, rootpage, CAST(sql AS BLOB) AS definition
      FROM main.sqlite_schema ORDER BY rowid`).safeIntegers().iterate()
    for (const object of objects) {
      result.objects += 1
      manifest.expect(['object', account, String(result.objects), String(object.native_id), object.type, object.name,
        object.tbl_name, String(object.rootpage), b64(object.definition)])
    }
    const tables = db.pragma('table_list').filter(table => table.schema === 'main' && table.name !== 'sqlite_schema')
    const info = db.prepare(`SELECT *, CAST(dflt_value AS BLOB) AS default_bytes
      FROM pragma_table_xinfo(?, 'main') ORDER BY cid`)
    for (const table of tables) {
      const columns = info.all(table.name)
      for (const column of columns) {
        manifest.expect(['column', account, table.name, column.cid, column.name, column.type,
          Boolean(column.notnull), b64(column.default_bytes), column.pk, column.hidden])
      }
      const rows = checkRows(db, account, table, columns, manifest)
      manifest.expect(['table', account, table.name, table.type, table.ncol, Boolean(table.wr), Boolean(table.strict),
        rows.rowid, String(rows.count), rows.digest])
      result.tables += 1
      result.rows += rows.count
    }
    db.exec('ROLLBACK')
  } finally {
    db.close()
  }
  const after = fs.statSync(file, { bigint: true })
  requireCondition(after.ino === stat.ino && after.dev === stat.dev && after.size === stat.size &&
    after.mtimeNs === stat.mtimeNs && after.ctimeNs === stat.ctimeNs, 'SOURCE_SNAPSHOT_CHANGED')
  assertNoSidecars(file)
  return result
}

function main() {
  const config = configuredOptions()
  const dataDir = fs.realpathSync(config['data-dir'])
  const target = checkRecords(pgManifest(config))
  target.expect(['batch', config['batch-id'].toLowerCase()])
  const accountSets = {}
  const identities = new Set()
  const codes = config['include-apparel'] ? ACCOUNTS : ACCOUNTS.slice(0, 2)
  for (const code of codes) accountSets[code] = inspectSnapshot(dataDir, code, target, identities)
  target.finish()
  console.log(JSON.stringify({ verified: true, accountSets }))
}

try {
  main()
} catch (error) {
  // psql/SQLite 异常可能包含连接详情或业务字段，输出仅限已登记的错误码。
  console.error(error instanceof VerificationError ? error.code : 'STAGING_VERIFICATION_FAILED')
  process.exitCode = 1
}
