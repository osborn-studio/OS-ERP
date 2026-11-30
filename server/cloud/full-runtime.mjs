/**
 * ============================================================================
 * 文件标识：server/cloud/full-runtime.mjs ｜ 使用 PostgreSQL 提交原 ERP 账套
 * ============================================================================
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { assertDatabaseMode } from '../db/runtime-policy.js'
import { MIGRATIONS_DIR } from '../db/migrations/runner.js'
import { createCheckpointCommitter } from './checkpoint-worker.mjs'
import { openLegacyConnection } from './legacy-connection.mjs'
import { matchesCloudVerifier } from './access-gate.mjs'

export const checkpointAccounts = Object.freeze(['cosmetic', 'food', 'apparel'])

function runtimeError(code, message) {
  return Object.assign(new Error(message), { code, status: 503 })
}

export function sqliteDigest(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

const migrationFiles = fs.readdirSync(MIGRATIONS_DIR).filter(name => /^\d{3}_[A-Za-z0-9_.-]+\.cjs$/.test(name))
const expectedMigrations = new Map(migrationFiles.map(name => [
  name.slice(0, -4), sqliteDigest(fs.readFileSync(path.join(MIGRATIONS_DIR, name)))
]))

export function validateOriginalAccount(db, mode) {
  assertDatabaseMode(db, mode)
  if (db.pragma('integrity_check', { simple: true }) !== 'ok' || db.prepare('SELECT 1 FROM pragma_foreign_key_check LIMIT 1').get()) {
    throw runtimeError('CLOUD_CHECKPOINT_INTEGRITY', '账套未通过完整性检查')
  }
  const actual = db.prepare('SELECT id, checksum FROM schema_migrations').all()
  if (actual.length !== expectedMigrations.size || actual.some(item => expectedMigrations.get(item.id) !== item.checksum)) {
    throw runtimeError('CLOUD_CHECKPOINT_SCHEMA', '账套的数据库迁移与此 ERP 源码版本不匹配')
  }
}

export function createFullRuntime({ store, mode, snapshots, committer = createCheckpointCommitter(), accessGate, restoreVerifier }) {
  const accounts = new Map()
  let degraded = false
  const stale = () => runtimeError('CLOUD_CHECKPOINT_NEEDS_RELOAD', '云端账套已更新或无法确认状态，请重新载入后再试')
  function requireCurrent() {
    if (degraded) throw stale()
  }
  try {
    for (const code of checkpointAccounts) {
      const saved = snapshots[code]
      if (!saved) throw runtimeError('CLOUD_CHECKPOINT_MISSING', '云端账套尚未迁入')
      const account = { generation: saved.generation, digest: saved.digest }
      account.db = openLegacyConnection(saved.bytes, {
        persist(bytes) {
          requireCurrent()
          try {
            committer.commit(code, account.generation, bytes)
            account.generation = String(BigInt(account.generation) + 1n)
            account.digest = sqliteDigest(bytes)
          } catch (error) {
            degraded = true
            throw error
          }
        }
      })
      accounts.set(code, account)
      validateOriginalAccount(account.db, mode)
    }
  } catch (error) {
    for (const { db } of accounts.values()) db.close()
    void committer.close()
    throw error
  }
  return {
    accessGate,
    available() { return !degraded },
    async migrationReceipt(req, res) {
      if (!matchesCloudVerifier(req.get('X-ERP-Restore-Key'), restoreVerifier)) {
        return res.status(401).json({ success: false, error: 'CLOUD_RESTORE_ACCESS_REQUIRED' })
      }
      const states = await Promise.all(checkpointAccounts.map(code => store.head(code)))
      return res.json({ success: true, accounts: Object.fromEntries(checkpointAccounts.map((code, index) => [code, states[index]])) })
    },
    connection(code) {
      requireCurrent()
      const account = accounts.get(code)
      if (!account) throw runtimeError('CLOUD_CHECKPOINT_ACCOUNT', '云端账套不存在')
      return account.db
    },
    async verifyCurrent() {
      requireCurrent()
      const before = checkpointAccounts.map(code => {
        const { generation, digest } = accounts.get(code)
        return { generation, digest }
      })
      const states = await Promise.all(checkpointAccounts.map(code => store.head(code)))
      requireCurrent()
      for (let i = 0; i < checkpointAccounts.length; i += 1) {
        const local = accounts.get(checkpointAccounts[i])
        const remote = states[i]
        // HEAD 发出后本进程可能已经提交了较新的版本；相等版本必须有相同摘要。
        if (!remote || BigInt(remote.generation) < BigInt(before[i].generation) || BigInt(remote.generation) > BigInt(local.generation) ||
            (remote.generation === before[i].generation && remote.digest !== before[i].digest) ||
            (remote.generation === local.generation && remote.digest !== local.digest)) {
          degraded = true
          throw stale()
        }
      }
    }
  }
}
