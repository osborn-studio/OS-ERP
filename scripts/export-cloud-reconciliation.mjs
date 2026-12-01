/**
 * ============================================================================
 * 文件标识：scripts/export-cloud-reconciliation.mjs ｜ 两账套采购对账演示快照导出
 * ============================================================================
 * 【职责】只读两个已标记为 demo 的独立 SQLite 账库，生成一次性 PostgreSQL 导入文件。
 * 用法：node scripts/export-cloud-reconciliation.mjs --data-dir /absolute/demo --out /absolute/new.sql
 */

import Database from 'better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { INDUSTRIES, ROOT_DIR, requireExplicitDataDir } from '../server/db/index.js'
import { assertDatabaseMode } from '../server/db/runtime-policy.js'

const ACCOUNT_SETS = ['cosmetic', 'food']
const TOTAL_FIELDS = ['system_qty', 'system_amount', 'supplier_qty', 'supplier_amount', 'diff_qty', 'diff_amount']
const DOCUMENT_FIELDS = ['source_type', 'doc_no', 'business_date', 'order_no', 'system_qty', 'system_amount']
const LINE_FIELDS = [...DOCUMENT_FIELDS, 'supplier_qty', 'supplier_amount', 'diff_qty', 'diff_amount', 'status']

function selectFields(value, fields) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('预期采购对账快照对象')
  const entries = Object.entries(value).filter(([key]) => fields.includes(key))
  if (entries.some(([, field]) => field !== null && !['number', 'string'].includes(typeof field))) {
    throw new Error('采购对账快照字段格式错误')
  }
  return Object.fromEntries(entries)
}

function decodeSnapshot(row) {
  try {
    const totals = selectFields(JSON.parse(row.totals_json), TOTAL_FIELDS)
    const lines = JSON.parse(row.lines_json).map(line => ({
      ...selectFields(line, LINE_FIELDS),
      ...(line.source_docs === undefined ? {} : {
        source_docs: line.source_docs.map(doc => selectFields(doc, DOCUMENT_FIELDS))
      })
    }))
    return { totals, lines }
  } catch {
    throw new Error(`采购对账快照格式有误，记录 ID ${row.id}`)
  }
}

// 以 UTF-8 十六进制表达字面量，单引号、反斜杠、换行和 Unicode 不进入 SQL 文本语法。
function literal(text) {
  if (typeof text !== 'string' || text.includes('\0')) throw new Error('采购对账快照含无效文本')
  return `convert_from(decode('${Buffer.from(text, 'utf8').toString('hex')}', 'hex'), 'UTF8')`
}

function openSources(dataDir) {
  const identities = new Set()
  return ACCOUNT_SETS.map(code => {
    const industry = INDUSTRIES[code]
    const filename = path.join(dataDir, industry.db)
    const stat = fs.lstatSync(filename, { bigint: true })
    if (!stat.isFile() || fs.realpathSync(filename) !== filename) {
      throw new Error(`账套 ${code} 需要数据目录内的真实数据库文件`)
    }
    const identity = `${stat.dev}:${stat.ino}`
    if (identities.has(identity)) throw new Error('账套数据库文件重复')
    identities.add(identity)
    return { code, name: industry.accountSetName, filename }
  })
}

function readRows({ filename }) {
  const db = new Database(filename, { readonly: true, fileMustExist: true })
  try {
    assertDatabaseMode(db, 'demo')
    const rows = db.prepare(`
      SELECT r.id,r.doc_no,s.name AS supplier_name,w.name AS warehouse_name,
             r.match_mode,r.period_start,r.period_end,r.status,r.revision,r.totals_json,r.lines_json
        FROM purchase_reconciliations r
        JOIN suppliers s ON s.id=r.supplier_id
        JOIN warehouses w ON w.id=r.warehouse_id
       ORDER BY r.id
    `).safeIntegers().all()
    for (const { id, revision } of rows) {
      if (id < 1n || id > BigInt(Number.MAX_SAFE_INTEGER) || revision < 1n || revision > 2147483647n) {
        throw new Error('采购对账快照的 ID 或版本超出目标库范围')
      }
    }
    return rows
  } finally {
    db.close()
  }
}

function toImportSql(sources) {
  const lines = [
    '-- ERP 采购对账演示快照。先由目标 schema 的迁移执行者应用 server/cloud/schema.sql。',
    '-- 已有账套、快照与授权状态按目标库保留。导入后请按账套核对行数、状态和版本。',
    'BEGIN;'
  ]
  const counts = {}
  for (const source of sources) {
    const rows = readRows(source)
    counts[source.code] = rows.length
    lines.push(`INSERT INTO erp_cloud_account_sets (code, name, enabled)
VALUES (${literal(source.code)}, ${literal(source.name)}, true)
ON CONFLICT DO NOTHING;`)
    for (const row of rows) {
      const { totals, lines: snapshotLines } = decodeSnapshot(row)
      const values = [
        literal(source.code), row.id, literal(row.doc_no), literal(row.supplier_name), literal(row.warehouse_name),
        literal(row.match_mode), `${literal(row.period_start)}::date`, `${literal(row.period_end)}::date`,
        literal(row.status), row.revision, `${literal(JSON.stringify(totals))}::jsonb`,
        `${literal(JSON.stringify(snapshotLines))}::jsonb`
      ]
      lines.push(`INSERT INTO erp_cloud_reconciliations
  (account_set, id, doc_no, supplier_name, warehouse_name, match_mode, period_start, period_end, status, revision, totals, lines)
VALUES (${values.join(', ')})
ON CONFLICT DO NOTHING;`)
    }
  }
  lines.push('COMMIT;', '')
  return { sql: lines.join('\n'), counts }
}

function main() {
  const { values } = parseArgs({ options: { 'data-dir': { type: 'string' }, out: { type: 'string' } } })
  const dataPath = values['data-dir']
  const output = values.out
  if (!dataPath || !output || !path.isAbsolute(dataPath) || !path.isAbsolute(output) || path.extname(output) !== '.sql') {
    throw new Error('请明确指定 --data-dir <绝对路径> --out <新的绝对 SQL 路径>')
  }
  const dataDir = requireExplicitDataDir({ GML_DATA_DIR: fs.realpathSync(dataPath) })
  if (!fs.statSync(dataDir).isDirectory()) throw new Error('--data-dir 必须为目录')
  const outputPath = path.join(fs.realpathSync(path.dirname(output)), path.basename(output))
  const repositoryPath = fs.realpathSync(ROOT_DIR)
  const inRepository = path.relative(repositoryPath, outputPath)
  if (inRepository !== '..' && !inRepository.startsWith(`..${path.sep}`) && !path.isAbsolute(inRepository)) {
    throw new Error('导出文件请放在源码仓库之外')
  }
  const { sql, counts } = toImportSql(openSources(dataDir))
  fs.writeFileSync(outputPath, sql, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
  console.log(JSON.stringify({ accountSets: counts, snapshotCount: Object.values(counts).reduce((sum, n) => sum + n, 0) }))
}

try {
  main()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
