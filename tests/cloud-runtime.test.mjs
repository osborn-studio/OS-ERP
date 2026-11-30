/**
 * ============================================================================
 * 文件标识：tests/cloud-runtime.test.mjs ｜ 云端先行版的请求契约、账套隔离与会话撤销
 * ============================================================================
 */
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import bcrypt from 'bcryptjs'
import { createCloudApp } from '../server/cloud/app.js'
import { cloudStorageConfig, createCloudStore } from '../server/cloud/store.js'

test('REST and Broker connection settings are validated before requests', () => {
  const broker = cloudStorageConfig({})
  assert.equal(broker.base, 'http://127.0.0.1:9001/rest/v1')
  assert.equal(broker.headers.apikey, 'qwenwork-runtime-broker')
  assert.throws(() => cloudStorageConfig({ QW_DB_BROKER_URL: 'https://elsewhere.example/' }), { code: 'CLOUD_DATABASE_CONFIG' })
  assert.throws(() => cloudStorageConfig({ SUPABASE_INSTANCE_ID: 'test' }), { code: 'CLOUD_DATABASE_CONFIG' })
  const legacy = cloudStorageConfig({
    SUPABASE_URL: 'https://db.example', SUPABASE_ANON_KEY: 'test', SUPABASE_INSTANCE_ID: 'tenant'
  })
  assert.equal(legacy.base, 'https://db.example/rest/v1')
  assert.equal(legacy.headers['X-Instance-ID'], 'tenant')
  const direct = cloudStorageConfig({
    ERP_CLOUD_REST_URL: 'https://db.example/v1', ERP_CLOUD_REST_TOKEN: 'test', ERP_CLOUD_REST_SCHEMA: 'erp'
  })
  assert.equal(direct.base, 'https://db.example/v1')
  assert.equal(direct.headers['Accept-Profile'], 'erp')
})

test('cloud Node app binds reads to the JWT account set and rejects writes and stale sessions', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-cloud-test-'))
  const secret = randomBytes(32).toString('hex')
  fs.writeFileSync(path.join(root, 'index.html'), '<html>cloud React entry</html>')
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const accounts = ['cosmetic', 'food'].map(code => ({ code, name: code, enabled: true }))
  const users = accounts.map(({ code }) => ({
    account_set: code, username: 'buyer', display_name: `Buyer ${code}`, role: 'purchase',
    password_hash: bcrypt.hashSync(`synthetic-password-${code}`, 4), auth_version: 1, active: true
  }))
  const reconciliations = [
    { account_set: 'cosmetic', id: 1, doc_no: 'PRC01', supplier_name: 'Cosmetic vendor', status: 'confirmed', totals: {}, lines: [] },
    { account_set: 'food', id: 1, doc_no: 'PRC01', supplier_name: 'Food vendor', status: 'difference', totals: {}, lines: [] },
    { account_set: 'food', id: 2, doc_no: 'PRC02', supplier_name: 'Food vendor', status: 'confirmed', totals: {}, lines: [] }
  ]
  const tables = new Map([
    ['erp_cloud_account_sets', accounts],
    ['erp_cloud_users', users],
    ['erp_cloud_reconciliations', reconciliations]
  ])
  let returnWrongAccount = false
  const store = createCloudStore({
    env: { ERP_CLOUD_REST_URL: 'http://127.0.0.1:54321/rest/v1', ERP_CLOUD_REST_TOKEN: 'synthetic-backend-token' },
    fetcher: async (url, { method, headers, redirect }) => {
      assert.equal(url.hostname, '127.0.0.1')
      assert.equal(method, 'GET')
      assert.equal(headers.Authorization, 'Bearer synthetic-backend-token')
      assert.equal(redirect, 'error')
      const table = url.pathname.split('/').at(-1)
      assert.ok(tables.has(table))
      const query = url.searchParams
      const matches = tables.get(table).filter(row => [...query].every(([key, value]) =>
        !value.startsWith('eq.') || (returnWrongAccount && table === 'erp_cloud_reconciliations' && key === 'account_set') ||
        String(row[key]) === value.slice(3)
      ))
      const offset = Number(query.get('offset') || 0)
      const limit = Number(query.get('limit') ?? matches.length)
      const rows = matches.slice(offset, offset + limit).map(row => Object.fromEntries(
        query.get('select').split(',').filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]])
      ))
      return Response.json(rows, { headers: { 'content-range': `*/${matches.length}` } })
    }
  })
  const app = createCloudApp({ store, distDir: root, sessionSecret: secret })
  const server = app.listen(0, '127.0.0.1')
  t.after(() => new Promise(resolve => server.close(resolve)))
  await once(server, 'listening')
  const origin = `http://127.0.0.1:${server.address().port}`
  const call = async (route, { token, body, method = body ? 'POST' : 'GET' } = {}) => {
    const res = await fetch(origin + '/api/cloud' + route, {
      method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined
    })
    return { status: res.status, payload: await res.json() }
  }
  assert.equal((await call('/health')).payload.data.storage, 'postgresql-rest')
  const login = async accountSet => {
    const result = await call('/login', { body: { accountSet, username: 'buyer', password: `synthetic-password-${accountSet}` } })
    assert.equal(result.status, 200)
    assert.equal(result.payload.data.user.accountSet, accountSet)
    assert.equal(JSON.stringify(result.payload).includes('password_hash'), false)
    return result.payload.data.token
  }
  const cosmetic = await login('cosmetic')
  const food = await login('food')
  const route = '/purchase/reconciliations'
  assert.equal((await call(route)).status, 401)
  const a = await call(route + '?accountSet=food', { token: cosmetic })
  assert.deepEqual(a.payload.data.list.map(row => row.supplier_name), ['Cosmetic vendor'])
  const b = await call(route + '?status=confirmed&pageSize=1', { token: food })
  assert.equal(b.payload.data.total, 1)
  assert.equal(b.payload.data.list[0].id, 2)
  assert.equal((await call(route + '/1', { token: food })).payload.data.supplier_name, 'Food vendor')
  assert.equal((await call(route + '/2', { token: cosmetic })).status, 404)
  assert.equal((await call(route + '/9007199254740992', { token: cosmetic })).status, 400)
  assert.equal((await call(route + '/1', { token: cosmetic, method: 'PATCH', body: {} })).status, 501)
  returnWrongAccount = true
  assert.equal((await call(route, { token: cosmetic })).status, 503)
  returnWrongAccount = false
  users[0].auth_version += 1
  assert.equal((await call(route, { token: cosmetic })).status, 401)
  assert.equal((await call(route, { token: food })).status, 200)
})
