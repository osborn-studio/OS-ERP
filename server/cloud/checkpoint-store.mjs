/**
 * ============================================================================
 * 文件标识：server/cloud/checkpoint-store.mjs ｜ PostgreSQL 账套检查点存储
 * ============================================================================
 */

import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { gzip, gunzip } from 'node:zlib'
import { cloudError, cloudStorageConfig } from './store.js'

// Each account set has a separate table, and table names are never supplied by a caller.
const TABLES = new Map([
  ['cosmetic', 'erp_checkpoint_cosmetic'],
  ['food', 'erp_checkpoint_food'],
  ['apparel', 'erp_checkpoint_apparel']
])
const CONFIG_TABLE = 'erp_cloud_full_config'
const SQLITE_MAGIC = Buffer.from('SQLite format 3\0')
const DEFAULT_PAYLOAD_BYTES = 8 * 1024 * 1024
const MAX_PAYLOAD_BYTES = 16 * 1024 * 1024 // also enforced by checkpoint-schema.sql
const MAX_SQLITE_BYTES = 64 * 1024 * 1024
const MAX_GENERATION = 9223372036854775807n
const META_COLUMNS = 'id,account_set,generation,digest'
const gzipAsync = promisify(gzip)
const gunzipAsync = promisify(gunzip)

const contract = () => cloudError('CLOUD_CHECKPOINT_CONTRACT', '云端账套存储返回了不符合约定的结果')
const unavailable = () => cloudError('CLOUD_CHECKPOINT_UNAVAILABLE', '暂时无法访问云端账套存储')
const conflict = () => cloudError('CLOUD_CHECKPOINT_CONFLICT', '云端账套版本已变化，不能覆盖现有数据', 409)
const limit = () => cloudError('CLOUD_CHECKPOINT_LIMIT', '单个账套检查点超出存储传输限制', 413)
const invalid = () => cloudError('CLOUD_CHECKPOINT_INVALID_STATE', '账套检查点或版本无效')
const corrupt = () => cloudError('CLOUD_CHECKPOINT_CORRUPT', '云端账套检查点未通过完整性校验')

function positiveInteger(value, min, max) {
  const number = typeof value === 'string' && /^[0-9]+$/.test(value) ? Number(value) : value
  if (!Number.isInteger(number) || number < min || number > max) {
    throw cloudError('CLOUD_CHECKPOINT_CONFIG', '云端账套存储传输限制配置无效')
  }
  return number
}

function validateGeneration(value, error) {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,18}$/.test(value)) throw error()
  const parsed = BigInt(value)
  if (parsed > MAX_GENERATION) throw error()
  return parsed
}

function validateMetadata(rows, accountSet) {
  if (!Array.isArray(rows) || rows.length > 1) throw contract()
  if (rows.length === 0) return null
  const row = rows[0]
  if (!row || row.id !== 1 || row.account_set !== accountSet || typeof row.digest !== 'string' || !/^[a-f0-9]{64}$/.test(row.digest)) {
    throw contract()
  }
  validateGeneration(row.generation, contract)
  return row
}

function metadata(row) {
  if (!row) return null
  return { generation: row.generation, digest: row.digest }
}

function sqliteImage(bytes) {
  return bytes.length >= 100 && bytes.subarray(0, SQLITE_MAGIC.length).equals(SQLITE_MAGIC)
}

function digestOf(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

async function encode(bytes, maxPayload) {
  if (!(bytes instanceof Uint8Array)) throw invalid()
  if (bytes.byteLength > MAX_SQLITE_BYTES) throw limit()
  const buffer = Buffer.from(bytes)
  if (!sqliteImage(buffer)) throw invalid()
  const compressed = await gzipAsync(buffer, { level: 1 })
  const payload = compressed.toString('base64')
  if (payload.length > maxPayload) throw limit()
  return { digest: digestOf(buffer), payload }
}

async function decode(row, maxPayload) {
  const { payload } = row
  if (typeof payload !== 'string' || payload.length === 0 || payload.length > maxPayload || payload.length % 4 !== 0) throw corrupt()
  const compressed = Buffer.from(payload, 'base64')
  if (compressed.toString('base64') !== payload) throw corrupt()
  let bytes
  try {
    bytes = await gunzipAsync(compressed, { maxOutputLength: MAX_SQLITE_BYTES })
  } catch {
    throw corrupt()
  }
  if (!sqliteImage(bytes) || digestOf(bytes) !== row.digest) throw corrupt()
  return { ...metadata(row), bytes }
}

async function readJson(response, maximumLength) {
  const expectedLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(expectedLength) && expectedLength > maximumLength) {
    await response.body?.cancel()
    throw limit()
  }
  if (!response.body) throw contract()
  const reader = response.body.getReader()
  const parts = []
  let length = 0
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    length += value.byteLength
    if (length > maximumLength) {
      await reader.cancel()
      throw limit()
    }
    parts.push(value)
  }
  try {
    return JSON.parse(Buffer.concat(parts, length).toString('utf8'))
  } catch {
    throw contract()
  }
}

export function createCheckpointStore({ env = process.env, fetcher = globalThis.fetch, maxPayloadBytes, timeoutMs } = {}) {
  const config = cloudStorageConfig(env)
  const maxPayload = positiveInteger(maxPayloadBytes ?? env.ERP_CLOUD_CHECKPOINT_MAX_BYTES ?? DEFAULT_PAYLOAD_BYTES, 1, MAX_PAYLOAD_BYTES)
  const timeout = positiveInteger(timeoutMs ?? env.ERP_CLOUD_CHECKPOINT_TIMEOUT_MS ?? 12_000, 1, 120_000)

  async function request(table, method, query, body, maximumLength = 2_048) {
    const url = new URL(`${config.base}/${table}`)
    url.search = new URLSearchParams(query).toString()
    const writing = method !== 'GET'
    const headers = { ...config.headers, Accept: 'application/json', 'Cache-Control': 'no-cache, no-store' }
    if (writing) {
      if (headers['Accept-Profile']) headers['Content-Profile'] = headers['Accept-Profile']
      headers['Content-Type'] = 'application/json'
      headers.Prefer = 'return=representation'
    }
    let response
    try {
      response = await fetcher(url, {
        method, headers, body: writing ? JSON.stringify(body) : undefined,
        redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(timeout)
      })
    } catch {
      throw unavailable()
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      if (response.status === 413) throw limit()
      if (writing && response.status === 409) throw conflict()
      throw unavailable()
    }
    try {
      return await readJson(response, maximumLength)
    } catch (error) {
      if (error?.code?.startsWith('CLOUD_CHECKPOINT_')) throw error
      throw unavailable()
    }
  }

  async function requestAccount(accountSet, method, { payload = false, previous, body } = {}) {
    const table = TABLES.get(accountSet)
    if (!table) throw invalid()
    const query = { select: payload ? `${META_COLUMNS},payload` : META_COLUMNS }
    if (method !== 'POST') {
      query.id = 'eq.1'
      query.account_set = `eq.${accountSet}`
    }
    if (previous !== undefined) query.generation = `eq.${previous}`
    const rows = await request(table, method, query, body, payload ? maxPayload + 2_048 : 2_048)
    return validateMetadata(rows, accountSet)
  }

  async function head(accountSet) {
    return metadata(await requestAccount(accountSet, 'GET'))
  }

  async function write(accountSet, previous, sqliteBytes) {
    if (!TABLES.has(accountSet)) throw invalid()
    const initialize = previous === undefined
    const generation = initialize ? '1' : (validateGeneration(previous, invalid) + 1n).toString()
    validateGeneration(generation, invalid)
    const { digest, payload } = await encode(sqliteBytes, maxPayload)
    const matches = row => row?.generation === generation && row?.digest === digest
    let failure
    try {
      const receipt = await requestAccount(accountSet, initialize ? 'POST' : 'PATCH', {
        previous,
        body: { ...(initialize ? { id: 1, account_set: accountSet } : {}), generation, digest, payload }
      })
      if (matches(receipt)) return metadata(receipt)
      failure = contract()
    } catch (error) {
      failure = error
    }
    // If the response was lost or a caller replays the same revision and bytes,
    // acknowledge success only from the exact generation and digest now stored.
    const actual = await head(accountSet)
    if (matches(actual)) return actual
    if (initialize ? actual !== null : actual?.generation !== previous) throw conflict()
    throw failure
  }

  return {
    kind: config.kind,
    head,
    async runtimeSecret() {
      const rows = await request(CONFIG_TABLE, 'GET', { select: 'id,jwt_secret', id: 'eq.1' })
      if (!Array.isArray(rows) || rows.length !== 1 || rows[0]?.id !== 1 ||
          typeof rows[0].jwt_secret !== 'string' || !/^[0-9a-f]{64}$/.test(rows[0].jwt_secret)) {
        throw contract()
      }
      return rows[0].jwt_secret
    },
    async read(accountSet) {
      const row = await requestAccount(accountSet, 'GET', { payload: true })
      return row ? await decode(row, maxPayload) : null
    },
    initialize(accountSet, bytes) {
      return write(accountSet, undefined, bytes)
    },
    async compareAndSwap(accountSet, expectedGeneration, bytes) {
      if (expectedGeneration === undefined) throw invalid()
      return write(accountSet, expectedGeneration, bytes)
    }
  }
}
