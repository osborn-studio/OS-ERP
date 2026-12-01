/**
 * ============================================================================
 * 文件标识：server/cloud/restore-setup.mjs ｜ 一次性接收原有 ERP 账套
 * ============================================================================
 */
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import Database from 'better-sqlite3'
import express from 'express'
import { matchesCloudVerifier } from './access-gate.mjs'
import { checkpointAccounts, sqliteDigest, validateOriginalAccount } from './full-runtime.mjs'

const decompress = promisify(gunzip)
const maxSnapshotBytes = 64 * 1024 * 1024
const restorePartBytes = 384 * 1024
const restorePage = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>伴圆 ERP · 初始迁移</title><main><h1>伴圆 ERP · 初始迁移</h1><p>提交已校验的原账套快照。已有账套不会被覆盖。</p><form id="restore"><p><label>迁移密钥 <input name="token" type="password" autocomplete="off" required></label></p><p><label>丽人化妆品有限公司 <input type="file" name="cosmetic" accept=".db"></label></p><p><label>天意集团 <input type="file" name="food" accept=".db"></label></p><p><label>服装测试库 <input type="file" name="apparel" accept=".db"></label></p><button>迁入账套</button></form><p id="status" role="status"></p></main><script src="/__erp_restore_client.js" defer></script></html>`

const restoreClient = `
const form = document.getElementById('restore');
const status = document.getElementById('status');
const partBytes = ${restorePartBytes};
const maxBytes = ${maxSnapshotBytes};
form.addEventListener('submit', async event => {
  event.preventDefault();
  const data = new FormData(form);
  const settings = [['cosmetic','丽人化妆品'],['food','天意集团'],['apparel','服装测试库']];
  const selected = settings.filter(([key]) => data.get(key)?.size);
  if (!selected.length) { status.textContent = '请至少选一个账套快照'; return; }
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    for (const [key, label] of selected) {
      const file = data.get(key);
      if (file.size > maxBytes) { status.textContent = label + '超过账套大小限制'; return; }
      status.textContent = '正在校验 ' + label;
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()));
      const nonce = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
      const headers = { 'X-ERP-Restore-Key': data.get('token'), 'X-ERP-Restore-Nonce': nonce, 'X-ERP-Restore-Bytes': String(file.size) };
      const endpoint = '/__erp_restore/' + key + '/';
      const partCount = Math.ceil(file.size / partBytes);
      for (let part = 0; part < partCount; part += 1) {
        status.textContent = '正在导入 ' + label + '（' + (part + 1) + ' / ' + partCount + '）';
        const offset = part * partBytes;
        const response = await fetch(endpoint + part, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/octet-stream' }, body: file.slice(offset, offset + partBytes) });
        const result = await response.json();
        if (!response.ok) { status.textContent = label + '未迁入（' + result.error + '）'; return; }
        if (result.alreadyRestored) break;
      }
      const response = await fetch(endpoint + 'complete', { method: 'POST', headers });
      const result = await response.json();
      if (!response.ok) { status.textContent = label + '未迁入（' + result.error + '）'; return; }
      if (result.complete) { status.textContent = '账套已迁入，正在启动 ERP。请稍候打开首页。'; return; }
    }
    status.textContent = '所选账套已迁入，等待其余账套。';
  } catch { status.textContent = '无法确认迁移结果，请回到首页核对。'; }
  finally { button.disabled = false; }
});`;

export function createRestoreSetup({ accessGate, store, mode, restoreVerifier, expectedDigests, missing, onComplete }) {
  const app = express()
  const pending = new Map()
  const initializing = new Map()
  app.disable('x-powered-by')
  app.use((req, res, next) => {
    res.set('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
    accessGate(req, res, next)
  })
  app.get('/', (_req, res) => res.type('html').send(restorePage))
  app.get('/__erp_restore_client.js', (_req, res) => res.type('js').send(restoreClient))

  const auth = (req, res, next) => {
    if (matchesCloudVerifier(req.get('X-ERP-Restore-Key'), restoreVerifier)) return next()
    return res.status(401).json({ success: false, error: 'CLOUD_RESTORE_ACCESS_REQUIRED' })
  }

  function fail(res, status, error) {
    return res.status(status).json({ success: false, error })
  }

  function done(res) {
    if (!missing.size) res.once('finish', onComplete)
    return res.json({ success: true, complete: !missing.size })
  }

  async function install(scope, bytes, res) {
    if (!missing.has(scope)) return done(res)
    if (sqliteDigest(bytes) !== expectedDigests[scope]) return fail(res, 422, 'CLOUD_RESTORE_SNAPSHOT_MISMATCH')
    try {
      const db = new Database(bytes, { readonly: true })
      try { validateOriginalAccount(db, mode) } finally { db.close() }
    } catch {
      return fail(res, 422, 'CLOUD_RESTORE_INVALID_SNAPSHOT')
    }

    let operation = initializing.get(scope)
    if (!operation) {
      operation = Promise.resolve().then(() => store.initialize(scope, bytes)).then(() => {
        missing.delete(scope)
        pending.delete(scope)
      })
      initializing.set(scope, operation)
    }
    try { await operation } finally {
      if (initializing.get(scope) === operation) initializing.delete(scope)
    }
    return done(res)
  }

  const chunkHeaders = (req, res, next) => {
    const scope = req.params.accountSet
    const declared = req.get('X-ERP-Restore-Bytes')
    if (!checkpointAccounts.includes(scope) || !/^[1-9][0-9]{0,7}$/.test(declared ?? '')) {
      return fail(res, 400, 'CLOUD_RESTORE_INPUT')
    }
    const size = Number(declared)
    if (size < 100 || size > maxSnapshotBytes) return fail(res, 400, 'CLOUD_RESTORE_INPUT')
    const nonce = req.get('X-ERP-Restore-Nonce')
    if (!/^[a-f0-9]{64}$/.test(nonce ?? '') || nonce !== expectedDigests[scope]) {
      return fail(res, 422, 'CLOUD_RESTORE_SNAPSHOT_MISMATCH')
    }
    res.locals.restoreSize = size
    next()
  }

  app.post('/__erp_restore/:accountSet/complete', auth, chunkHeaders, express.raw({ type: () => true, inflate: false, limit: 0 }), (req, res, next) => {
    const scope = req.params.accountSet
    if (!missing.has(scope)) return done(res)
    const transfer = pending.get(scope)
    if (!transfer || transfer.size !== res.locals.restoreSize || transfer.received !== transfer.size) {
      return fail(res, 409, 'CLOUD_RESTORE_INCOMPLETE')
    }
    return install(scope, Buffer.concat(transfer.chunks, transfer.size), res).catch(next)
  })

  app.post('/__erp_restore/:accountSet/:part', auth, chunkHeaders, express.raw({ type: 'application/octet-stream', inflate: false, limit: restorePartBytes }), (req, res) => {
    const { accountSet: scope, part } = req.params
    const { restoreSize: size } = res.locals
    const index = /^(?:0|[1-9][0-9]{0,2})$/.test(part) ? Number(part) : -1
    const partCount = Math.ceil(size / restorePartBytes)
    const expectedLength = Math.min(restorePartBytes, size - index * restorePartBytes)
    if (index < 0 || index >= partCount || !Buffer.isBuffer(req.body) || req.body.length !== expectedLength) {
      return fail(res, 400, 'CLOUD_RESTORE_INPUT')
    }
    if (!missing.has(scope)) return res.json({ success: true, receivedParts: partCount, alreadyRestored: true })

    let transfer = pending.get(scope)
    if (!transfer && index === 0) {
      transfer = { size, received: 0, chunks: [] }
      pending.set(scope, transfer)
    }
    if (!transfer || transfer.size !== size || index > transfer.chunks.length ||
        (index < transfer.chunks.length && !transfer.chunks[index].equals(req.body))) {
      return fail(res, 409, 'CLOUD_RESTORE_PART_CONFLICT')
    }
    if (index === transfer.chunks.length) {
      transfer.chunks.push(req.body)
      transfer.received += req.body.length
    }
    return res.json({ success: true, receivedParts: transfer.chunks.length })
  })

  app.post('/__erp_restore/:accountSet', auth, express.raw({ type: 'application/octet-stream', inflate: false, limit: '16mb' }), (req, res, next) => {
    const run = async () => {
      const scope = req.params.accountSet
      if (!checkpointAccounts.includes(scope) || !Buffer.isBuffer(req.body) || !req.body.length) {
        return res.status(400).json({ success: false, error: 'CLOUD_RESTORE_INPUT' })
      }
      if (!missing.has(scope)) return done(res)
      let bytes
      try { bytes = await decompress(req.body, { maxOutputLength: maxSnapshotBytes }) }
      catch { return fail(res, 422, 'CLOUD_RESTORE_INVALID_SNAPSHOT') }
      return install(scope, bytes, res)
    }
    run().catch(next)
  })

  app.use((_req, res) => res.status(503).json({ success: false, error: 'CLOUD_RESTORE_PENDING' }))
  app.use((error, _req, res, _next) => {
    const known = /^CLOUD_[A-Z_]+$/.test(error?.code ?? '')
    const status = error?.type === 'entity.too.large' ? 413 : known ? error.status : 503
    res.status(status).json({ success: false, error: known ? error.code : 'CLOUD_RESTORE_UNAVAILABLE' })
  })
  return app
}
