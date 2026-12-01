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
const CHUNK_BYTES = 256 * 1024
const MAX_CHUNK_PAYLOAD_BYTES = 360_000 // also enforced by checkpoint-chunks-schema.sql
const CHUNK_CONCURRENCY = 4
const REMEMBERED_CHUNKS = 4_096
const MANIFEST_FORMAT = 'erp-checkpoint-chunks-v1'
const META_COLUMNS = 'id,account_set,generation,digest'
const CHUNK_META_COLUMNS = 'digest,byte_length'
const DIGEST = /^[a-f0-9]{64}$/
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
  if (!row || row.id !== 1 || row.account_set !== accountSet || typeof row.digest !== 'string' || !DIGEST.test(row.digest)) {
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

function encode(bytes, maxPayload) {
  if (!(bytes instanceof Uint8Array)) throw invalid()
  if (bytes.byteLength > MAX_SQLITE_BYTES) throw limit()
  const buffer = Buffer.from(bytes)
  if (!sqliteImage(buffer)) throw invalid()
  const chunks = []
  const unique = new Map()
  for (let start = 0; start < buffer.length; start += CHUNK_BYTES) {
    const bytes = buffer.subarray(start, start + CHUNK_BYTES)
    const digest = digestOf(bytes)
    const reference = { digest, byte_length: bytes.length }
    chunks.push(reference)
    if (!unique.has(digest)) unique.set(digest, { reference, bytes })
  }
  const payload = Buffer.from(JSON.stringify({ format: MANIFEST_FORMAT, byte_length: buffer.length, chunks })).toString('base64')
  if (payload.length > maxPayload) throw limit()
  return { digest: digestOf(buffer), payload, chunks: [...unique.values()] }
}

function decodeBase64(payload, maxPayload) {
  if (typeof payload !== 'string' || payload.length === 0 || payload.length > maxPayload || payload.length % 4 !== 0) throw corrupt()
  const bytes = Buffer.from(payload, 'base64')
  if (bytes.toString('base64') !== payload) throw corrupt()
  return bytes
}

async function decompress(payload, bytesLimit) {
  try {
    return await gunzipAsync(payload, { maxOutputLength: bytesLimit })
  } catch {
    throw corrupt()
  }
}

function decodeManifest(bytes) {
  let manifest
  try { manifest = JSON.parse(bytes.toString('utf8')) } catch { throw corrupt() }
  if (manifest?.format !== MANIFEST_FORMAT || !Number.isInteger(manifest.byte_length) ||
      manifest.byte_length < 100 || manifest.byte_length > MAX_SQLITE_BYTES || !Array.isArray(manifest.chunks) ||
      manifest.chunks.length !== Math.ceil(manifest.byte_length / CHUNK_BYTES)) throw corrupt()
  for (const [index, chunk] of manifest.chunks.entries()) {
    const length = Math.min(CHUNK_BYTES, manifest.byte_length - index * CHUNK_BYTES)
    if (!chunk || typeof chunk.digest !== 'string' || !DIGEST.test(chunk.digest) || chunk.byte_length !== length) throw corrupt()
  }
  return manifest
}

function limitedConcurrency(maximum) {
  let active = 0
  const waiting = []
  return async task => {
    if (active < maximum) active += 1
    else await new Promise(resolve => waiting.push(resolve))
    try {
      return await task()
    } finally {
      if (waiting.length) waiting.shift()()
      else active -= 1
    }
  }
}

async function awaitChunks(operations) {
  // Stop publishing on any failed chunk and wait for in-flight requests before returning.
  const outcomes = await Promise.allSettled(operations)
  const rejected = outcomes.find(outcome => outcome.status === 'rejected')
  if (rejected) throw rejected.reason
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
  const maxChunkPayload = Math.min(maxPayload, MAX_CHUNK_PAYLOAD_BYTES)
  const doChunk = limitedConcurrency(CHUNK_CONCURRENCY)
  const knownChunks = new Map()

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

  function sameChunk(row, reference) {
    return row?.digest === reference.digest && row.byte_length === reference.byte_length
  }

  function rememberChunk(key, reference) {
    knownChunks.set(key, reference.byte_length)
    if (knownChunks.size > REMEMBERED_CHUNKS) knownChunks.delete(knownChunks.keys().next().value)
  }

  async function readChunk(table, reference) {
    const rows = await request(table, 'GET', { select: `${CHUNK_META_COLUMNS},payload`, digest: `eq.${reference.digest}` }, undefined, maxChunkPayload + 2_048)
    if (!Array.isArray(rows) || rows.length > 1) throw contract()
    if (!rows.length) return null
    if (!sameChunk(rows[0], reference)) throw corrupt()
    const compressed = decodeBase64(rows[0].payload, maxChunkPayload)
    const bytes = await decompress(compressed, reference.byte_length)
    if (bytes.length !== reference.byte_length || digestOf(bytes) !== reference.digest) throw corrupt()
    rememberChunk(`${table}:${reference.digest}`, reference)
    return bytes
  }

  async function writeChunk(table, { reference, bytes }) {
    const key = `${table}:${reference.digest}`
    if (knownChunks.get(key) === reference.byte_length) return
    const payload = (await gzipAsync(bytes, { level: 1 })).toString('base64')
    if (payload.length > maxChunkPayload) throw limit()
    let failure
    try {
      const receipt = await request(table, 'POST', { select: CHUNK_META_COLUMNS }, { ...reference, payload })
      if (Array.isArray(receipt) && receipt.length === 1 && sameChunk(receipt[0], reference)) {
        rememberChunk(key, reference)
        return
      }
      failure = contract()
    } catch (error) {
      failure = error
    }
    // A concurrent identical insert or a lost HTTP receipt can be recovered only
    // by reading and verifying the immutable bytes addressed by this digest.
    if (await readChunk(table, reference)) return
    throw failure
  }

  async function decode(accountSet, row) {
    const payload = decodeBase64(row.payload, maxPayload)
    let bytes
    if (payload[0] === 0x1f && payload[1] === 0x8b) {
      // Checkpoints published before chunking are still valid recovery images.
      bytes = await decompress(payload, MAX_SQLITE_BYTES)
    } else {
      const manifest = decodeManifest(payload)
      const table = `${TABLES.get(accountSet)}_chunks`
      bytes = Buffer.allocUnsafe(manifest.byte_length)
      await awaitChunks(manifest.chunks.map((reference, index) => doChunk(async () => {
        const chunk = await readChunk(table, reference)
        if (!chunk) throw corrupt()
        chunk.copy(bytes, index * CHUNK_BYTES)
      })))
    }
    if (!sqliteImage(bytes) || digestOf(bytes) !== row.digest) throw corrupt()
    return { ...metadata(row), bytes }
  }

  async function write(accountSet, previous, sqliteBytes) {
    if (!TABLES.has(accountSet)) throw invalid()
    const initialize = previous === undefined
    const generation = initialize ? '1' : (validateGeneration(previous, invalid) + 1n).toString()
    validateGeneration(generation, invalid)
    const { digest, payload, chunks } = encode(sqliteBytes, maxPayload)
    const matches = row => row?.generation === generation && row?.digest === digest
    const initial = await head(accountSet)
    if (matches(initial)) return initial
    if (initialize ? initial !== null : initial?.generation !== previous) throw conflict()
    const table = `${TABLES.get(accountSet)}_chunks`
    await awaitChunks(chunks.map(chunk => doChunk(() => writeChunk(table, chunk))))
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
      return row ? await decode(accountSet, row) : null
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
