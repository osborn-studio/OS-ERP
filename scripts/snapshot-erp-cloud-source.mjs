/**
 * ============================================================================
 * 文件标识：scripts/snapshot-erp-cloud-source.mjs ｜ 只读留存 ERP 账套完整迁移基线
 * ============================================================================
 */

import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'
import Database from 'better-sqlite3'
import { INDUSTRIES, ROOT_DIR, requireExplicitDataDir } from '../server/db/index.js'
import { assertDatabaseMode } from '../server/db/runtime-policy.js'

const accountSets = ['cosmetic', 'food']

function isOutside(directory, target) {
  const relative = path.relative(directory, target)
  return relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)
}

async function regularFile(file) {
  const stat = await fs.lstat(file, { bigint: true })
  if (!stat.isFile()) throw new Error('账套源文件必须是普通文件')
  return `${stat.dev}:${stat.ino}`
}

async function fileHash(file) {
  const hash = createHash('sha256')
  for await (const bytes of createReadStream(file)) hash.update(bytes)
  return hash.digest('hex')
}

async function snapshot(file, destination, accountSet) {
  const source = new Database(file, { readonly: true, fileMustExist: true })
  try {
    assertDatabaseMode(source, 'demo')
    await fs.writeFile(destination, '', { flag: 'wx', mode: 0o600 })
    await source.backup(destination)
  } finally {
    source.close()
  }

  // 把备份落回单文件模式，保证后续读取无需源库 WAL。
  const backup = new Database(destination, { fileMustExist: true })
  let details
  try {
    if (backup.pragma('journal_mode = DELETE', { simple: true }) !== 'delete') throw new Error('备份尚未完成单文件固化')
    const integrity = backup.pragma('integrity_check', { simple: true })
    if (integrity !== 'ok') throw new Error('备份未通过 SQLite 完整性校验')
    assertDatabaseMode(backup, 'demo')
    details = {
      tableCount: backup.prepare("SELECT count(*) AS n FROM pragma_table_list WHERE schema = 'main' AND type IN ('table','virtual') AND name NOT LIKE 'sqlite_%'").get().n,
      userCount: backup.prepare('SELECT count(*) AS n FROM users').get().n,
      migrationCount: backup.prepare('SELECT count(*) AS n FROM schema_migrations').get().n,
      foreignKeyViolations: backup.prepare('SELECT count(*) AS n FROM pragma_foreign_key_check').get().n
    }
  } finally {
    backup.close()
  }
  const handle = await fs.open(destination, 'r')
  try { await handle.sync() } finally { await handle.close() }
  return { accountSet, file: path.basename(destination), ...details, sha256: await fileHash(destination) }
}

async function main() {
  const { values } = parseArgs({ options: {
    'data-dir': { type: 'string' }, out: { type: 'string' }, 'include-apparel': { type: 'boolean' }
  } })
  if (!values['data-dir'] || !values.out || !path.isAbsolute(values.out)) {
    throw new Error('用法：node scripts/snapshot-erp-cloud-source.mjs --data-dir <绝对演示目录> --out <新的绝对备份目录> [--include-apparel]')
  }
  const input = await fs.realpath(requireExplicitDataDir({ GML_DATA_DIR: values['data-dir'] }))
  const output = path.join(await fs.realpath(path.dirname(values.out)), path.basename(values.out))
  if (!isOutside(input, output) || !isOutside(await fs.realpath(ROOT_DIR), output)) {
    throw new Error('备份目录必须在源数据和源码仓库之外')
  }
  const codes = values['include-apparel'] ? [...accountSets, 'apparel'] : accountSets
  const paths = codes.map(code => path.join(input, INDUSTRIES[code].db))
  const identities = await Promise.all(paths.map(regularFile))
  if (new Set(identities).size !== codes.length) throw new Error('账套必须来自物理独立的数据库文件')

  await fs.mkdir(output, { mode: 0o700 })
  const startedAt = new Date().toISOString()
  const accounts = []
  for (const [index, code] of codes.entries()) {
    accounts.push(await snapshot(paths[index], path.join(output, INDUSTRIES[code].db), code))
  }
  // manifest 最后写入，缺失代表目录内的快照尚未通过全部检查。
  const manifest = { format: 1, startedAt, completedAt: new Date().toISOString(), consistency: 'online-snapshot-per-account-set', accounts }
  const handle = await fs.open(path.join(output, 'manifest.json'), 'wx', 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(manifest, null, 2)}\n`)
    await handle.sync()
  } finally {
    await handle.close()
  }
  console.log(JSON.stringify(manifest))
}

try {
  await main()
} catch (error) {
  console.error(`全量备份未完成：${error.code || error.message}`)
  process.exitCode = 1
}
