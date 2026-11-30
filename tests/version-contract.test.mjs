import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes, randomInt } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import Database from 'better-sqlite3'
import jwt from 'jsonwebtoken'
import { BACK_AUD } from '../server/middleware/auth.js'
import { VERSION, buildSha, versionInfo } from '../server/version.js'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const PACKAGE_VERSION = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version
const BUILD_SHA = 'f'.repeat(40)

async function server(t, extraEnv = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'os-erp-version-'))
  const probe = net.createServer()
  probe.listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = probe.address().port
  await new Promise(resolve => probe.close(resolve))
  const env = {
    PATH: process.env.PATH, HOME: dir, TMPDIR: dir, HOST: '127.0.0.1', PORT: String(port),
    GML_RUNTIME_MODE: 'test', GML_DATA_DIR: dir, GML_DB: '', GML_JWT_SECRET: randomBytes(32).toString('hex'),
    ...extraEnv
  }
  const child = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let ready = false
  let stderr = ''
  child.stdout.on('data', data => { ready ||= data.toString().includes('服务已启动') })
  child.stderr.on('data', data => { stderr += data.toString() })
  const stopped = once(child, 'close')
  t.after(async () => {
    if (child.exitCode === null) child.kill('SIGTERM')
    await stopped
    rmSync(dir, { recursive: true, force: true })
  })
  for (let i = 0; i < 1200 && !ready && child.exitCode === null; i++) await delay(50)
  assert.ok(ready, `server must start in test mode\n${stderr}`)
  const request = (route, method = 'GET', body, headers = {}) => fetch(`http://127.0.0.1:${port}${route}`, {
    method, headers: { 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(5000)
  })
  return { request, dir }
}

test('server/version.js is the single version source and validates the build SHA', () => {
  assert.equal(VERSION, PACKAGE_VERSION)
  assert.match(VERSION, /^\d+\.\d+\.\d+/)
  assert.equal(buildSha({ GML_BUILD_SHA: BUILD_SHA }), BUILD_SHA)
  assert.equal(buildSha({ GML_BUILD_SHA: ' AbCdEf0123 ' }), 'abcdef0123')
  for (const bad of ['', '  ', 'not a sha', 'abc', 'g'.repeat(40), '0'.repeat(65)]) {
    assert.equal(buildSha({ GML_BUILD_SHA: bad }), null, JSON.stringify(bad))
  }
  const info = versionInfo({ GML_BUILD_SHA: BUILD_SHA })
  assert.deepEqual(Object.keys(info).sort(), ['build_sha', 'version'])
  assert.equal(info.version, PACKAGE_VERSION)
  assert.equal(info.build_sha, BUILD_SHA)
})

test('/api, /api/meta/health, the AI manifest and MCP serverInfo report one version and build SHA', { timeout: 180000 }, async t => {
  const { request } = await server(t, { GML_BUILD_SHA: BUILD_SHA })

  const root = await request('/api')
  assert.equal(root.status, 200)
  const rootData = (await root.json()).data
  assert.equal(rootData.version, PACKAGE_VERSION)
  assert.equal(rootData.build_sha, BUILD_SHA)

  const health = await request('/api/meta/health')
  assert.equal(health.status, 200)
  const healthData = (await health.json()).data
  assert.equal(healthData.status, 'ok')
  assert.equal(healthData.version, PACKAGE_VERSION)
  assert.equal(healthData.build_sha, BUILD_SHA)

  const manifest = await request('/api/ai/manifest')
  assert.equal(manifest.status, 200)
  const manifestData = (await manifest.json()).data
  assert.equal(manifestData.system.version, PACKAGE_VERSION)
  assert.equal(manifestData.system.build_sha, BUILD_SHA)

  const mcp = await request('/mcp', 'POST', { jsonrpc: '2.0', id: 1, method: 'initialize' })
  assert.equal(mcp.status, 200)
  const serverInfo = (await mcp.json()).result.serverInfo
  assert.equal(serverInfo.version, PACKAGE_VERSION)
  assert.equal(serverInfo.build_sha, BUILD_SHA)
})

test('company account sets preserve legacy codes, bind sessions and audit login only in the selected database', { timeout: 180000 }, async t => {
  const { request, dir } = await server(t, { GML_SESSION_TRANSPORT: 'cookie' })
  const expected = { cosmetic: '丽人化妆品有限公司', food: '天意集团' }
  const industries = await request('/api/auth/industries')
  assert.equal(industries.status, 200)
  const options = (await industries.json()).data
  for (const option of options) assert.equal(typeof option.visible, 'boolean', 'legacy visibility remains explicit')
  assert.deepEqual(options.filter(option => option.visible !== false).map(option => [option.code, option.accountSetName]).sort(), Object.entries(expected).sort())
  assert.deepEqual(options.filter(option => option.visible && option.dealerPortal).map(option => option.code), ['cosmetic'])
  assert.equal(options.find(option => option.code === 'apparel')?.visible, false, 'hidden apparel remains compatible')

  const databases = Object.fromEntries(Object.keys(expected).map(code => [code,
    new Database(path.join(dir, `gml_${code}.db`), { readonly: true, fileMustExist: true })
  ]))
  t.after(() => Object.values(databases).forEach(db => db.close()))
  for (const [code, db] of Object.entries(databases)) {
    assert.equal(db.prepare("SELECT name FROM orgs WHERE code = 'ORG_HQ' AND parent_id IS NULL").get()?.name, expected[code])
  }
  const loginCounts = () => Object.fromEntries(Object.entries(databases).map(([code, db]) => [code,
    db.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE action='LOGIN' AND module='auth'").get().count
  ]))
  const assertIdentity = (data, code) => {
    assert.equal(data.username, 'admin')
    assert.equal(data.industry, code)
    assert.equal(data.accountSetName, expected[code])
  }
  const login = async (code, previousCode, cookie) => {
    const response = await request('/api/auth/login', 'POST', { username: 'admin', password: '12345', industry: code }, {
      'x-industry': previousCode, ...(cookie ? { cookie } : {})
    })
    assert.equal(response.status, 200, `login to ${code} must ignore the previous account set`)
    const result = (await response.json()).data
    assert.equal(result.transport, 'cookie')
    assert.equal(result.token, undefined, 'cookie login must not expose its JWT in JSON')
    assertIdentity(result.user, code)
    const sessionCookie = response.headers.getSetCookie().find(value => value.startsWith('gml_session='))?.split(';', 1)[0]
    assert.ok(sessionCookie, 'successful cookie login must issue a session cookie')
    return sessionCookie
  }
  const me = async (code, headers) => {
    const response = await request('/api/auth/me', 'GET', undefined, headers)
    assert.equal(response.status, 200)
    assertIdentity((await response.json()).data, code)
  }

  const before = loginCounts()
  const cosmeticCookie = await login('cosmetic', 'food')
  assert.deepEqual(loginCounts(), { cosmetic: before.cosmetic + 1, food: before.food })
  await me('cosmetic', { cookie: cosmeticCookie, 'x-industry': 'food' })

  // Both the old header and an actual old HttpOnly session accompany the second login.
  // Reading audit counts through read-only connections catches accidental use of the old request context.
  const foodCookie = await login('food', 'cosmetic', cosmeticCookie)
  assert.deepEqual(loginCounts(), { cosmetic: before.cosmetic + 1, food: before.food + 1 })
  await me('food', { cookie: foodCookie, 'x-industry': 'cosmetic' })

  // Bearer transport remains accepted and its signed account set wins over a different cookie/header.
  const cosmeticToken = decodeURIComponent(cosmeticCookie.slice('gml_session='.length))
  await me('cosmetic', { authorization: `Bearer ${cosmeticToken}`, cookie: foodCookie, 'x-industry': 'food' })

  const beforeDealer = loginCounts()
  const rejected = await request('/api/auth/login', 'POST', {
    username: 'admin', password: '12345', industry: 'cosmetic', portal: 'dealer'
  }, { cookie: foodCookie })
  assert.equal(rejected.status, 401)
  assert.deepEqual(rejected.headers.getSetCookie(), [], 'rejected dealer login cannot replace the current session')
  assert.deepEqual(loginCounts(), beforeDealer)
  await me('food', { cookie: foodCookie })

  const dealerLogin = await request('/api/auth/login', 'POST', {
    username: 'dealer01', password: '12345', industry: 'cosmetic', portal: 'dealer'
  }, { cookie: foodCookie })
  assert.equal(dealerLogin.status, 200)
  const dealer = (await dealerLogin.json()).data.user
  assert.equal(dealer.role, 'dealer')
  assert.equal(dealer.industry, 'cosmetic')
  assert.deepEqual(loginCounts(), { cosmetic: beforeDealer.cosmetic + 1, food: beforeDealer.food })
  const dealerCookie = dealerLogin.headers.getSetCookie().find(value => value.startsWith('gml_session='))?.split(';', 1)[0]
  assert.ok(dealerCookie)
  const dealerCustomers = await request('/api/order-center/customers', 'GET', undefined, { cookie: dealerCookie })
  assert.equal(dealerCustomers.status, 200)
  assert.deepEqual((await dealerCustomers.json()).data.list.map(customer => [customer.source_type, customer.source_id]), [['dealer', dealer.dealer_id]])
  const headquarters = await request('/api/dealers/overview', 'GET', undefined, { cookie: dealerCookie })
  assert.equal(headquarters.status, 403)
})

test('both demo account sets use the common initial password, with dealer access only in cosmetic', { timeout: 180000 }, async t => {
  const secret = randomBytes(32).toString('hex')
  const { request, dir } = await server(t, { GML_RUNTIME_MODE: 'demo', GML_JWT_SECRET: secret })

  for (const code of ['cosmetic', 'food']) {
    const db = new Database(path.join(dir, `gml_${code}.db`), { readonly: true, fileMustExist: true })
    try {
      const accounts = db.prepare("SELECT id,username,role,auth_version FROM users WHERE status='active' ORDER BY id").all()
      assert.ok(accounts.some(user => user.role === 'store'), `${code} seeded store accounts`)
      assert.ok(accounts.some(user => user.role === 'dealer'), `${code} retains dealer history`)

      for (const user of accounts) {
        const response = await request('/api/auth/login', 'POST', { username: user.username, password: '12345', industry: code })
        if (code === 'food' && user.role === 'dealer') {
          assert.equal(response.status, 401, 'ordinary login rejects legacy food dealer')
          const portal = await request('/api/auth/login', 'POST', { username: user.username, password: '12345', industry: code, portal: 'dealer' })
          assert.equal(portal.status, 401, 'dedicated login rejects legacy food dealer')
          const priorSession = jwt.sign({ uid: user.id, auth_version: user.auth_version, industry: code }, secret, { audience: BACK_AUD, expiresIn: '1m' })
          const me = await request('/api/auth/me', 'GET', undefined, { authorization: `Bearer ${priorSession}` })
          assert.equal(me.status, 401, 'any existing dealer session is revoked immediately')
          assert.equal((await me.json()).error, 'SESSION_REVOKED')
          continue
        }
        assert.equal(response.status, 200, `${code}/${user.username} authenticates with the common password`)
        const { data } = await response.json()
        assert.equal(data.user.role, user.role)
        assert.equal(data.user.industry, code)
        if (user.role === 'store') {
          const headers = { authorization: `Bearer ${data.token}` }
          const [context, stocks] = await Promise.all([
            request('/api/pos/context', 'GET', undefined, headers),
            request('/api/pos/stocks', 'GET', undefined, headers)
          ])
          assert.equal(context.status, 200)
          const { store, warehouse } = (await context.json()).data
          assert.equal(store.id, data.user.store_id, `${code}/${user.username} keeps its store binding`)
          assert.equal(warehouse?.store_id, store.id, `${code}/${user.username} sees its own store warehouse`)
          assert.equal(stocks.status, 200)
          const stocked = (await stocks.json()).data
          assert.ok(stocked.some(row => row.qty_available > 0), `${code}/${user.username} has sellable stock`)
        }
      }

      const oldPassword = await request('/api/auth/login', 'POST', { username: 'purchase', password: '123456', industry: code })
      assert.equal(oldPassword.status, 401)
    } finally { db.close() }
  }
})

test('mall order cancel returns the persisted status', { timeout: 180000 }, async t => {
  const { request, dir } = await server(t)
  const phone = `139${String(randomInt(0, 1e8)).padStart(8, '0')}`
  const login = await request('/api/mall/login', 'POST', { phone, code: '1234' })
  assert.equal(login.status, 200)
  const mallHeaders = { 'x-mall-token': (await login.json()).data.token }

  // Hand-built fixture rows only: an active H5 platform and one pending order owned by this session.
  const db = new Database(path.join(dir, 'gml_cosmetic.db'))
  t.after(() => db.close())
  let platform = db.prepare("SELECT id FROM platforms WHERE code='H5' AND status='active'").get()?.id
  if (!platform) {
    platform = db.prepare("INSERT INTO platforms (code,name,type,status) VALUES ('H5','Version contract H5','self','active')").run().lastInsertRowid
  }
  const orderNo = `VC-${randomBytes(6).toString('hex')}`
  const orderId = Number(db.prepare(
    `INSERT INTO oms_orders (platform_id,platform_order_no,buyer_nick,order_time,pay_time,status,goods_amount,freight,pay_amount,receiver,receiver_phone,receiver_address)
     VALUES (?,?,?,datetime('now','localtime'),datetime('now','localtime'),'pending',100,0,100,'Version contract',?,'Contract street 1')`
  ).run(platform, orderNo, `会员${phone}`, phone).lastInsertRowid)

  const cancel = await request(`/api/mall/orders/${orderId}/cancel`, 'POST', {}, mallHeaders)
  assert.equal(cancel.status, 200)
  const result = await cancel.json()
  assert.equal(result.success, true)
  const persisted = db.prepare('SELECT status FROM oms_orders WHERE id=?').get(orderId).status
  assert.equal(persisted, 'cancelled')
  assert.equal(result.data.id, orderId)
  assert.equal(result.data.status, persisted, 'response status must be the persisted status, not a literal')

  const again = await request(`/api/mall/orders/${orderId}/cancel`, 'POST', {}, mallHeaders)
  assert.equal(again.status, 409)
  assert.equal(db.prepare('SELECT status FROM oms_orders WHERE id=?').get(orderId).status, 'cancelled')
})
