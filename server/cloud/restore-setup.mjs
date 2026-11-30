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
const restorePage = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>伴圆 ERP · 初始迁移</title><main><h1>伴圆 ERP · 初始迁移</h1><p>提交已校验的原账套快照。已有账套不会被覆盖。</p><form id="restore"><p><label>迁移密钥 <input name="token" type="password" autocomplete="off" required></label></p><p><label>丽人化妆品有限公司 <input type="file" name="cosmetic" accept=".db"></label></p><p><label>天意集团 <input type="file" name="food" accept=".db"></label></p><p><label>服装测试库 <input type="file" name="apparel" accept=".db"></label></p><button>迁入账套</button></form><p id="status" role="status"></p></main><script src="/__erp_restore_client.js" defer></script></html>`

const restoreClient = `
const form = document.getElementById('restore');
const status = document.getElementById('status');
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
      status.textContent = '正在导入 ' + label;
      const compressed = await new Response(file.stream().pipeThrough(new CompressionStream('gzip'))).blob();
      const response = await fetch('/__erp_restore/' + key, { method: 'POST', headers: {
        'Content-Type': 'application/octet-stream', 'X-ERP-Restore-Key': data.get('token')
      }, body: compressed });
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

  app.post('/__erp_restore/:accountSet', auth, express.raw({ type: 'application/octet-stream', inflate: false, limit: '16mb' }), (req, res, next) => {
    const run = async () => {
      const scope = req.params.accountSet
      if (!checkpointAccounts.includes(scope) || !Buffer.isBuffer(req.body) || !req.body.length) {
        return res.status(400).json({ success: false, error: 'CLOUD_RESTORE_INPUT' })
      }
      if (missing.has(scope)) {
        let bytes
        try {
          bytes = await decompress(req.body, { maxOutputLength: 64 * 1024 * 1024 })
          if (sqliteDigest(bytes) !== expectedDigests[scope]) {
            return res.status(422).json({ success: false, error: 'CLOUD_RESTORE_SNAPSHOT_MISMATCH' })
          }
          const db = new Database(bytes, { readonly: true })
          try { validateOriginalAccount(db, mode) } finally { db.close() }
        } catch {
          return res.status(422).json({ success: false, error: 'CLOUD_RESTORE_INVALID_SNAPSHOT' })
        }
        await store.initialize(scope, bytes)
        missing.delete(scope)
      }
      if (!missing.size) res.once('finish', onComplete)
      return res.json({ success: true, complete: !missing.size })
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
