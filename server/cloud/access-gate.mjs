/**
 * ============================================================================
 * 文件标识：server/cloud/access-gate.mjs ｜ 私有演示数据的站点入口
 * ============================================================================
 */
import { createHmac, createHash, timingSafeEqual } from 'node:crypto'
import express from 'express'

const accessPath = '/__erp_access'
const cookieName = 'erp_cloud_access'
const maxSessionSeconds = 8 * 60 * 60
const accessPage = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>伴圆 ERP · 站点访问</title><main><h1>伴圆 ERP</h1><form action="${accessPath}" method="post"><label>站点访问密钥 <input type="password" name="key" required autocomplete="current-password"></label> <button>进入 ERP</button></form></main></html>`

export function hasCloudVerifier(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
}

export function matchesCloudVerifier(key, verifier) {
  if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key) || !hasCloudVerifier(verifier)) return false
  return timingSafeEqual(createHash('sha256').update(key).digest(), Buffer.from(verifier, 'hex'))
}

export function createAccessGate({ verifier, secret, secureCookies = true }) {
  if (!hasCloudVerifier(verifier)) throw new Error('Private site access verifier is required')
  const mac = expires => createHmac('sha256', secret).update(`os-erp-private-access:${verifier}:${expires}`).digest('hex')
  function validCookie(req) {
    const parts = String(req.headers.cookie || '').match(/(?:^|;\s*)erp_cloud_access=(\d{10})\.([a-f0-9]{64})(?:;|$)/)
    if (!parts) return false
    const now = Math.floor(Date.now() / 1000)
    const until = Number(parts[1])
    return until >= now && until <= now + maxSessionSeconds && timingSafeEqual(Buffer.from(mac(until), 'hex'), Buffer.from(parts[2], 'hex'))
  }

  const router = express.Router()
  router.get(accessPath, (_req, res) => res.type('html').send(accessPage))
  router.post(accessPath, express.urlencoded({ extended: false, limit: '1kb' }), (req, res) => {
    if (!matchesCloudVerifier(req.body?.key, verifier)) return res.status(401).type('text').send('站点访问密钥无效')
    const expires = Math.floor(Date.now() / 1000) + maxSessionSeconds
    res.cookie(cookieName, `${expires}.${mac(expires)}`, { httpOnly: true, secure: secureCookies, sameSite: 'strict', maxAge: maxSessionSeconds * 1000 })
    res.redirect(303, '/')
  })
  router.use((req, res, next) => {
    if (matchesCloudVerifier(req.get('X-ERP-Cloud-Access'), verifier) || validCookie(req)) return next()
    if (req.method === 'GET' && req.accepts(['html', 'json']) === 'html' && !/^\/(api|mcp)(\/|$)/.test(req.path)) {
      return res.redirect(302, accessPath)
    }
    return res.status(401).json({ success: false, error: 'CLOUD_SITE_ACCESS_REQUIRED', message: '需要站点访问授权' })
  })
  return (req, res, next) => {
    res.set('Cache-Control', 'private, no-store')
    res.set('Referrer-Policy', 'no-referrer')
    return router(req, res, next)
  }
}
