/**
 * ============================================================================
 * 文件标识：tests/cloud-checkpoint-store.test.mjs ｜ 账套快照 REST 写入及恢复契约
 * ============================================================================
 */

import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import test from 'node:test'
import Database from 'better-sqlite3'
import { createCheckpointStore } from '../server/cloud/checkpoint-store.mjs'

const REST_ENV = {
  ERP_CLOUD_REST_URL: 'http://127.0.0.1:54321/rest/v1',
  ERP_CLOUD_REST_TOKEN: 'synthetic-backend-token',
  ERP_CLOUD_REST_SCHEMA: 'isolated_erp'
}

function sqliteSnapshot(amount) {
  const db = new Database(':memory:')
  try {
    db.exec('CREATE TABLE ledger (amount integer NOT NULL)')
    db.prepare('INSERT INTO ledger VALUES (?)').run(amount)
    return db.serialize()
  } finally {
    db.close()
  }
}

function backendFixture() {
  const rows = new Map()
  const reads = []
  const secret = randomBytes(32).toString('hex')
  let loseNextReceipt = false
  const fetcher = async (url, { method, headers, body, redirect, cache }) => {
    assert.equal(url.origin, 'http://127.0.0.1:54321')
    assert.equal(headers.Authorization, 'Bearer synthetic-backend-token')
    assert.equal(headers['Accept-Profile'], 'isolated_erp')
    assert.equal(redirect, 'error')
    assert.equal(cache, 'no-store')
    const table = url.pathname.split('/').at(-1)
    const accountSet = table.replace(/^erp_checkpoint_/, '')
    const query = url.searchParams
    if (table === 'erp_cloud_full_config') {
      assert.equal(method, 'GET')
      assert.equal(query.get('select'), 'id,jwt_secret')
      return Response.json([{ id: 1, jwt_secret: secret }])
    }
    assert.ok(['cosmetic', 'food', 'apparel'].includes(accountSet))
    const projected = row => Response.json(row ? [Object.fromEntries(query.get('select').split(',').map(key => [key, row[key]]))] : [])
    const current = rows.get(table)
    if (method !== 'POST') {
      assert.equal(query.get('id'), 'eq.1')
      assert.equal(query.get('account_set'), `eq.${accountSet}`)
    }
    if (method === 'GET') {
      reads.push({ table, select: query.get('select') })
      return projected(current)
    }
    assert.equal(headers['Content-Profile'], 'isolated_erp')
    assert.equal(headers['Content-Type'], 'application/json')
    assert.equal(headers.Prefer, 'return=representation')
    const requested = JSON.parse(body)
    if (method === 'POST') {
      if (current) return Response.json({}, { status: 409 })
      assert.equal(requested.id, 1)
      assert.equal(requested.account_set, accountSet)
      assert.equal(requested.generation, '1')
    } else {
      assert.equal(method, 'PATCH')
      assert.equal(Object.hasOwn(requested, 'id'), false)
      assert.equal(Object.hasOwn(requested, 'account_set'), false)
      assert.ok(query.has('generation'))
      if (!current || query.get('generation') !== `eq.${current.generation}`) return projected(null)
      assert.equal(BigInt(requested.generation), BigInt(current.generation) + 1n)
    }
    const next = { ...current, ...requested }
    rows.set(table, next)
    if (loseNextReceipt) {
      loseNextReceipt = false
      throw new Error('delivery failed after commit')
    }
    return projected(next)
  }
  return {
    fetcher, reads, secret, rows,
    loseNextReceipt() { loseNextReceipt = true }
  }
}

test('checkpoints persist exact bytes and use separate tables for account sets', async () => {
  const backend = backendFixture()
  const store = createCheckpointStore({ env: REST_ENV, fetcher: backend.fetcher })
  const cosmetic = sqliteSnapshot(20)
  const food = sqliteSnapshot(100)
  assert.equal(await store.runtimeSecret(), backend.secret)
  assert.equal(await store.head('cosmetic'), null)
  assert.equal(await store.read('food'), null)
  const first = await store.initialize('cosmetic', cosmetic)
  assert.equal(first.generation, '1')
  assert.equal(first.digest, createHash('sha256').update(cosmetic).digest('hex'))
  assert.deepEqual(await store.initialize('cosmetic', cosmetic), first)
  await assert.rejects(store.initialize('cosmetic', food), { code: 'CLOUD_CHECKPOINT_CONFLICT' })
  await store.initialize('food', food)
  const restore = createCheckpointStore({ env: REST_ENV, fetcher: backend.fetcher })
  assert.equal(await restore.runtimeSecret(), backend.secret)
  assert.deepEqual(await restore.head('cosmetic'), first)
  assert.equal(backend.reads.at(-1).select.includes('payload'), false)
  assert.deepEqual((await restore.read('cosmetic')).bytes, cosmetic)
  assert.deepEqual((await restore.read('food')).bytes, food)
  await assert.rejects(restore.read('erp_cloud_full_config'), { code: 'CLOUD_CHECKPOINT_INVALID_STATE' })
})

test('checkpoint CAS detects competing writers and recovers exact lost receipts', async () => {
  const backend = backendFixture()
  const store = createCheckpointStore({ env: REST_ENV, fetcher: backend.fetcher })
  const original = sqliteSnapshot(20)
  const first = sqliteSnapshot(30)
  const contender = sqliteSnapshot(90)
  await store.initialize('food', original)
  backend.loseNextReceipt()
  const acknowledged = await store.compareAndSwap('food', '1', first)
  assert.equal(acknowledged.generation, '2')
  assert.deepEqual(await store.compareAndSwap('food', '1', first), acknowledged)
  await assert.rejects(store.compareAndSwap('food', '1', contender), { code: 'CLOUD_CHECKPOINT_CONFLICT' })
  const races = await Promise.allSettled([
    store.compareAndSwap('food', '2', original),
    store.compareAndSwap('food', '2', contender)
  ])
  const winner = races.find(result => result.status === 'fulfilled')
  assert.equal(winner.value.generation, '3')
  assert.equal(races.filter(result => result.status === 'rejected' && result.reason.code === 'CLOUD_CHECKPOINT_CONFLICT').length, 1)
  assert.deepEqual(await store.head('food'), winner.value)
  assert.equal(await store.head('cosmetic'), null)
  await assert.rejects(store.compareAndSwap('food', '9223372036854775807', first), { code: 'CLOUD_CHECKPOINT_INVALID_STATE' })
})

test('corrupt bytes, mis-scoped metadata and transport bounds fail closed', async () => {
  const backend = backendFixture()
  const store = createCheckpointStore({ env: REST_ENV, fetcher: backend.fetcher })
  const original = sqliteSnapshot(50)
  await store.initialize('apparel', original)
  const row = backend.rows.get('erp_checkpoint_apparel')
  row.digest = 'b'.repeat(64)
  await assert.rejects(store.read('apparel'), { code: 'CLOUD_CHECKPOINT_CORRUPT' })
  row.account_set = 'food'
  await assert.rejects(store.head('apparel'), { code: 'CLOUD_CHECKPOINT_CONTRACT' })
  const bounded = createCheckpointStore({ env: REST_ENV, fetcher: backend.fetcher, maxPayloadBytes: 16 })
  await assert.rejects(bounded.initialize('cosmetic', original), { code: 'CLOUD_CHECKPOINT_LIMIT' })
  assert.equal(await store.head('cosmetic'), null)
  await assert.rejects(store.initialize('food', Buffer.alloc(100)), { code: 'CLOUD_CHECKPOINT_INVALID_STATE' })
})
