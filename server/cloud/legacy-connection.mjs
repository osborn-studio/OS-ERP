/**
 * ============================================================================
 * 文件标识：server/cloud/legacy-connection.mjs ｜ 在 PostgreSQL 确认后返回旧业务引擎的写入结果
 * ============================================================================
 * PostgreSQL 持有权威账套快照。旧 SQL 在内存 SQLite 执行，未确认的快照一律停止服务。
 */
import Database from 'better-sqlite3'

const READ_ONLY_PRAGMA = /^(?:(?:main|temp)\s*\.\s*)?(?:data_version|table_info|table_xinfo|table_list|index_info|index_list|index_xinfo|compile_options|quick_check|integrity_check|foreign_key_check|foreign_key_list)\b/i
const SQL_LITERAL_OR_COMMENT = /'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|--[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)/g
const EXTERNAL_DATABASE_SQL = /\b(?:ATTACH|DETACH)\b|\bVACUUM\s+(?:\w+\s+)?INTO\b/i
const SQLITE_MAGIC = Buffer.from('SQLite format 3\0')

function checkIsolatedSql(source) {
  if (typeof source !== 'string') return
  if (/\b(?:ATTACH|DETACH|VACUUM)\b/i.test(source) && EXTERNAL_DATABASE_SQL.test(source.replace(SQL_LITERAL_OR_COMMENT, ' '))) {
    throw Object.assign(new Error('云端账套只允许访问当前内存数据库'), { code: 'CLOUD_EXTERNAL_SQLITE_DATABASE' })
  }
}

function checkExecBoundary(source) {
  if (typeof source !== 'string' || !/\b(?:BEGIN|SAVEPOINT)\b/i.test(source)) return
  const text = source.replace(SQL_LITERAL_OR_COMMENT, ' ').replace(/^[\s;]+/, '')
  // A reopened transaction could conceal an earlier autocommit in the same SQL batch.
  // ERP's manual audit boundaries use individual exec calls and are supported.
  if (/;\s*(?:BEGIN|SAVEPOINT)\b/i.test(text)) {
    throw Object.assign(new Error('云端账套须单独执行事务开启语句'), { code: 'CLOUD_SQLITE_BATCH_BOUNDARY' })
  }
}

function prepareMayWrite(source) {
  if (typeof source !== 'string' || !/\bPRAGMA\b/i.test(source)) return false
  const text = source.replace(SQL_LITERAL_OR_COMMENT, ' ')
  const pragma = /^\s*PRAGMA\s+([\s\S]+)$/i.exec(text)
  return !!pragma && !READ_ONLY_PRAGMA.test(pragma[1].trim())
}

function unsupportedDatabaseOperation() {
  throw Object.assign(new Error('云端账套不允许加载外部 SQLite 扩展或启用非安全模式'), { code: 'CLOUD_UNSUPPORTED_SQLITE_OPERATION' })
}

/**
 * Acknowledge a commit with a synchronous persist(nextBytes, previousBytes) call.
 * A thrown error means the durable outcome may be unknown. Reopen from storage before serving this account again.
 */
export function openLegacyConnection(snapshot, { persist, databaseOptions } = {}) {
  if (!Buffer.isBuffer(snapshot) || snapshot.length < 100 || !snapshot.subarray(0, SQLITE_MAGIC.length).equals(SQLITE_MAGIC)) {
    throw new TypeError('需要完整的 SQLite 内存快照')
  }
  if (typeof persist !== 'function') throw new TypeError('需要同步的账套持久化回调')

  // SQLite deserialization cannot open WAL-formatted database headers. The authoritative
  // snapshot has already been checked and consolidated; only normalize the private copy.
  const bytes = Buffer.from(snapshot)
  if (bytes[18] === 2 && bytes[19] === 2) bytes[18] = bytes[19] = 1
  const raw = new Database(bytes, databaseOptions)
  let acknowledged
  try {
    raw.pragma('foreign_keys = ON')
    acknowledged = raw.serialize()
  } catch (error) {
    raw.close()
    throw error
  }
  let pending = false
  let failure = null
  let persisting = false

  function assertHealthy() {
    if (failure) throw failure
    if (persisting) throw new Error('持久化回调不能再次访问同一账套')
  }

  function flush() {
    if (!pending || !raw.open || raw.inTransaction) return
    pending = false
    try {
      const next = raw.serialize()
      if (acknowledged.equals(next)) return
      persisting = true
      const result = persist(next, acknowledged)
      if (result && typeof result.then === 'function') {
        Promise.resolve(result).catch(() => {})
        throw new TypeError('账套持久化必须在同步返回前确认')
      }
      acknowledged = next
    } catch (cause) {
      failure = Object.assign(new Error('账套写入未能确认，请重新载入云端账套', { cause }), {
        code: 'CLOUD_LEDGER_PERSIST_FAILED',
        status: 503
      })
      throw failure
    } finally {
      persisting = false
    }
  }

  function operation(run, mayWrite = false) {
    assertHealthy()
    try {
      return run()
    } finally {
      // exec can commit an earlier statement before reporting a later statement error.
      // After a rollback the binary comparison preserves the previous acknowledged image.
      pending ||= mayWrite
      flush()
    }
  }

  function wrapIterator(iterator, statement, mayWrite) {
    let buffered
    let position = 0
    let done = false
    return {
      statement,
      next() {
        if (done) return { done: true, value: undefined }
        assertHealthy()
        if (!mayWrite) return operation(() => iterator.next())
        // RETURNING results must not escape until SQLite finishes the statement and
        // the cloud acknowledges its commit. Legacy audit read iterators stay streaming.
        buffered ??= operation(() => Array.from(iterator), true)
        done = position >= buffered.length
        return { done, value: done ? undefined : buffered[position++] }
      },
      return() {
        done = true
        return iterator.return()
      },
      [Symbol.iterator]() { return this }
    }
  }

  function wrapStatement(statement, mayWrite) {
    const wrapped = {
      get database() { return db },
      get busy() { return statement.busy },
      get reader() { return statement.reader },
      get readonly() { return statement.readonly },
      get source() { return statement.source },
      iterate(...args) {
        return operation(() => wrapIterator(statement.iterate(...args), wrapped, mayWrite))
      }
    }
    for (const key of ['run', 'get', 'all']) {
      wrapped[key] = (...args) => operation(() => statement[key](...args), mayWrite)
    }
    for (const key of ['bind', 'pluck', 'expand', 'raw', 'safeIntegers', 'columns']) {
      wrapped[key] = (...args) => operation(() => {
        const result = statement[key](...args)
        return result === statement ? wrapped : result
      })
    }
    return wrapped
  }

  const db = {
    get name() { return raw.name },
    get open() { return raw.open && !failure },
    get inTransaction() { return raw.inTransaction },
    get readonly() { return raw.readonly },
    get memory() { return raw.memory },
    prepare(source) {
      checkIsolatedSql(source)
      const pragmaWrite = prepareMayWrite(source)
      const statement = operation(() => raw.prepare(source), pragmaWrite)
      return wrapStatement(statement, !statement.readonly || pragmaWrite)
    },
    exec(source) {
      checkIsolatedSql(source)
      checkExecBoundary(source)
      operation(() => raw.exec(source), true)
      return db
    },
    pragma(source, options) {
      return operation(() => raw.pragma(source, options), typeof source === 'string' && !READ_ONLY_PRAGMA.test(source.trim()))
    },
    transaction(run) {
      assertHealthy()
      const transaction = raw.transaction(run)
      const variants = {}
      for (const name of ['default', 'deferred', 'immediate', 'exclusive']) {
        variants[name] = function (...args) {
          return operation(() => transaction[name].apply(this, args))
        }
      }
      for (const variant of Object.values(variants)) {
        Object.defineProperties(variant, {
          default: { value: variants.default },
          deferred: { value: variants.deferred },
          immediate: { value: variants.immediate },
          exclusive: { value: variants.exclusive },
          database: { value: db, enumerable: true }
        })
      }
      return variants.default
    },
    close() {
      raw.close()
      return db
    },
    async backup(destination, options) {
      assertHealthy()
      // An asynchronous backup must never read future changes from the mutable engine.
      const backupSource = new Database(acknowledged, { readonly: true })
      try { return await backupSource.backup(destination, options) } finally { backupSource.close() }
    },
    unsafeMode(enabled = true) {
      assertHealthy()
      if (enabled) unsupportedDatabaseOperation()
      raw.unsafeMode(false)
      return db
    },
    loadExtension: unsupportedDatabaseOperation
  }
  for (const method of ['serialize', 'function', 'aggregate', 'table', 'defaultSafeIntegers']) {
    db[method] = (...args) => operation(() => {
      const result = raw[method](...args)
      return result === raw ? db : result
    })
  }
  return db
}
