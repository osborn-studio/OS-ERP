/**
 * ============================================================================
 * 文件标识：server/cloud/app.js ｜ 云端先行版的单进程 SPA、认证与采购对账只读 API
 * ============================================================================
 */
import fs from 'node:fs'
import path from 'node:path'
import bcrypt from 'bcryptjs'
import express from 'express'
import jwt from 'jsonwebtoken'
import { cloudError } from './store.js'

const ACTORS = new Set(['admin', 'scm', 'purchase', 'finance'])
const ACCOUNT_SETS = new Set(['cosmetic', 'food'])
const STATUS = new Set(['draft', 'difference', 'confirmed'])
const USERNAME = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,62}$/
const DUMMY_HASH = '$2a$12$Xue8lAEQUVLpH1eO2tZGU.4I/1wDNa4HP3PDE.pPntUqsau1FikYq'
const AUDIENCE = 'os-erp-cloud'
const ISSUER = 'os-erp-cloud-preview'
const invalidLogin = () => cloudError('CLOUD_INVALID_LOGIN', '账套、账号或密码无效', 401)
const invalidSession = () => cloudError('CLOUD_SESSION_INVALID', '云端会话已失效，请重新登录', 401)
const invalidInput = message => cloudError('CLOUD_INPUT_INVALID', message, 400)
const wrap = handler => (req, res, next) => Promise.resolve(handler(req, res)).catch(next)
const ok = (res, data) => res.json({ success: true, data })

function loginThrottle() {
  let started = 0
  let total = 0
  const attempts = new Map()
  return (req, res) => {
    const now = Date.now()
    if (now - started >= 60_000) {
      started = now
      total = 0
      attempts.clear()
    }
    const peer = req.socket.remoteAddress || 'local'
    const count = (attempts.get(peer) || 0) + 1
    if (count > 12 || total >= 72) {
      res.set('Retry-After', String(Math.ceil((60_000 - (now - started)) / 1000)))
      throw cloudError('CLOUD_LOGIN_RATE_LIMIT', '登录次数过多，请稍后重试', 429)
    }
    attempts.set(peer, count)
    total += 1
  }
}

function validActor(user) {
  return user?.active === true && ACTORS.has(user.role) && typeof user.display_name === 'string' &&
    Number.isSafeInteger(user.auth_version) && user.auth_version >= 1
}

function positive(value, name, max, fallback) {
  if (value === undefined && fallback !== undefined) return fallback
  const number = typeof value === 'string' && /^[1-9]\d{0,15}$/.test(value) ? Number(value) : NaN
  if (!Number.isSafeInteger(number) || number > max) throw invalidInput(`${name} 无效`)
  return number
}

export function createCloudApp({ store, distDir, sessionSecret }) {
  if (!sessionSecret || Buffer.byteLength(sessionSecret) < 32 || /^([a-zA-Z0-9])\1+$/.test(sessionSecret)) {
    throw cloudError('CLOUD_SESSION_CONFIG', '请配置由随机值生成的 ERP_CLOUD_SESSION_SECRET')
  }
  const index = path.join(distDir, 'index.html')
  if (!fs.statSync(index, { throwIfNoEntry: false })?.isFile()) {
    throw cloudError('CLOUD_UI_BUILD_REQUIRED', '请先构建 React 前端')
  }

  const app = express()
  app.disable('x-powered-by')
  app.use((req, res, next) => {
    res.set({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    })
    next()
  })
  app.use(express.json({ limit: '16kb' }))
  const limitLogin = loginThrottle()
  const isEnabled = async code => (await store.accountSets()).some(row => row.code === code)

  app.get('/api/cloud/health', wrap(async (_req, res) => {
    await store.probe()
    ok(res, { storage: store.kind, edition: 'preview', module: 'purchase_reconciliation', readOnly: true })
  }))

  app.get('/api/cloud/account-sets', wrap(async (_req, res) => {
    const rows = await store.accountSets()
    ok(res, rows.map(({ code, name }) => ({ code, name })))
  }))

  app.post('/api/cloud/login', wrap(async (req, res) => {
    limitLogin(req, res)
    const { accountSet, username, password } = req.body ?? {}
    if (!ACCOUNT_SETS.has(accountSet) || typeof username !== 'string' || !USERNAME.test(username) ||
        typeof password !== 'string' || !password || Buffer.byteLength(password) > 72) {
      throw invalidInput('请选择有效的账套并填写账号和密码')
    }
    const entity = await isEnabled(accountSet) ? await store.user(accountSet, username, { withPassword: true }) : null
    const matches = await bcrypt.compare(password, entity?.password_hash || DUMMY_HASH)
    if (!validActor(entity) || !matches) throw invalidLogin()
    const token = jwt.sign(
      { accountSet, version: entity.auth_version }, sessionSecret,
      { subject: username, audience: AUDIENCE, issuer: ISSUER, algorithm: 'HS256', expiresIn: '20m' }
    )
    ok(res, { token, user: { accountSet, name: entity.display_name, role: entity.role } })
  }))

  async function authenticate(req) {
    const bearer = /^Bearer ([A-Za-z0-9._-]{1,2048})$/.exec(req.get('Authorization') || '')
    if (!bearer) throw invalidSession()
    let claims
    try {
      claims = jwt.verify(bearer[1], sessionSecret, { audience: AUDIENCE, issuer: ISSUER, algorithms: ['HS256'] })
    } catch {
      throw invalidSession()
    }
    if (!ACCOUNT_SETS.has(claims?.accountSet) || typeof claims.sub !== 'string' || !USERNAME.test(claims.sub) ||
        !Number.isSafeInteger(claims.version) || !await isEnabled(claims.accountSet)) throw invalidSession()
    const entity = await store.user(claims.accountSet, claims.sub)
    if (!validActor(entity) || entity.auth_version !== claims.version) throw invalidSession()
    return claims.accountSet
  }

  app.get('/api/cloud/purchase/reconciliations', wrap(async (req, res) => {
    const accountSet = await authenticate(req)
    const page = positive(req.query.page, '页码', 10000, 1)
    const pageSize = positive(req.query.pageSize, '每页数量', 100, 20)
    const status = req.query.status || ''
    if (status && !STATUS.has(status)) throw invalidInput('对账状态无效')
    ok(res, await store.list(accountSet, { page, pageSize, status }))
  }))

  app.get('/api/cloud/purchase/reconciliations/:id', wrap(async (req, res) => {
    const accountSet = await authenticate(req)
    const id = positive(req.params.id, '对账单 ID', Number.MAX_SAFE_INTEGER)
    const row = await store.detail(accountSet, id)
    if (!row) throw cloudError('CLOUD_RECONCILIATION_NOT_FOUND', '采购对账单不存在', 404)
    ok(res, row)
  }))

  app.use('/api', (_req, _res, next) => next(cloudError('CLOUD_MODULE_NOT_MIGRATED', '云端先行版只开放采购对账查询', 501)))
  app.use('/assets', express.static(path.join(distDir, 'assets'), { index: false, immutable: true, maxAge: '1y' }))
  app.get('/', (_req, res) => res.redirect(302, '/cloud'))
  app.get('/cloud', (_req, res) => res.sendFile(index))
  app.use((_req, _res, next) => next(cloudError('CLOUD_ROUTE_NOT_FOUND', '页面不存在', 404)))

  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error)
    if (error.type === 'entity.parse.failed') error = invalidInput('请求格式无效')
    if (error.type === 'entity.too.large') error = cloudError('CLOUD_REQUEST_TOO_LARGE', '请求内容过大', 413)
    const known = /^CLOUD_[A-Z_]+$/.test(error.code || '')
    return res.status(known ? error.status : 500).json({
      success: false,
      code: known ? error.code : 'CLOUD_INTERNAL',
      message: known ? error.message : '云端请求处理失败'
    })
  })
  return app
}
