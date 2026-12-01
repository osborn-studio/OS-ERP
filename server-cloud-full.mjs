/**
 * ============================================================================
 * 文件标识：server-cloud-full.mjs ｜ 完整 ERP 的云端 Node 入口
 * ============================================================================
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createAccessGate, hasCloudVerifier } from './server/cloud/access-gate.mjs'
import { createCheckpointStore } from './server/cloud/checkpoint-store.mjs'
import { checkpointAccounts, createFullRuntime } from './server/cloud/full-runtime.mjs'
import { createRestoreSetup } from './server/cloud/restore-setup.mjs'

async function deploymentConfig() {
  let packaged = {}
  try { packaged = JSON.parse(await fs.readFile(new URL('./cloud-full-deployment.json', import.meta.url), 'utf8')) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  const host = process.env.HOST || packaged.host || '127.0.0.1'
  const port = Number(process.env.PORT || '8081')
  const loopback = ['127.0.0.1', '::1', 'localhost'].includes(host)
  if (!Number.isInteger(port) || port < 1 || port > 65535 || port === 9000) throw new Error('Invalid ERP cloud port')
  const accessVerifier = process.env.ERP_CLOUD_ACCESS_SHA256 || packaged.accessVerifier
  const restoreVerifier = process.env.ERP_CLOUD_RESTORE_SHA256 || packaged.restoreVerifier
  if (!hasCloudVerifier(accessVerifier) || !hasCloudVerifier(restoreVerifier) || accessVerifier === restoreVerifier) {
    throw new Error('Two independent private cloud verifiers are required')
  }
  const expectedDigests = process.env.ERP_CLOUD_EXPECTED_DIGESTS ? JSON.parse(process.env.ERP_CLOUD_EXPECTED_DIGESTS) : packaged.expectedDigests
  // 托管进程可能通过 loopback 接收代理请求。打包配置的站点始终按 HTTPS 发 Cookie。
  const secureCookies = Boolean(packaged.buildSha) || !loopback
  return { host, port, secureCookies, accessVerifier, restoreVerifier, expectedDigests, buildSha: packaged.buildSha }
}

async function loadSnapshots(store) {
  return Object.fromEntries(await Promise.all(checkpointAccounts.map(async code => [code, await store.read(code)])))
}

async function start() {
  const config = await deploymentConfig()
  if (!(await fs.stat(new URL('./dist/index.html', import.meta.url))).isFile()) throw new Error('Complete ERP React build required')
  const store = createCheckpointStore()
  const secret = await store.runtimeSecret()
  const accessGate = createAccessGate({ verifier: config.accessVerifier, secret, secureCookies: config.secureCookies })
  const mode = 'demo'
  const snapshots = await loadSnapshots(store)
  const missing = new Set(checkpointAccounts.filter(code => snapshots[code] === null))
  async function launch(saved) {
    process.env.HOST = config.host
    process.env.PORT = String(config.port)
    process.env.TZ = 'Asia/Shanghai'
    process.env.GML_RUNTIME_MODE = mode
    process.env.GML_DATA_DIR = await fs.mkdtemp(path.join(os.tmpdir(), 'erp-cloud-scratch-'))
    process.env.GML_JWT_SECRET = secret
    if (config.secureCookies) process.env.GML_COOKIE_SECURE = 'always'
    if (config.buildSha) process.env.GML_BUILD_SHA = config.buildSha
    const { installCheckpointDatabases } = await import('./server/db/index.js')
    const { jwtSecretPosture } = await import('./server/middleware/auth.js')
    // 原演示平台的密文用种子生成时的默认封存密钥读取。新令牌和新密文始终使用 PostgreSQL 生成的新密钥。
    const legacySeedKey = jwtSecretPosture({ GML_RUNTIME_MODE: 'demo' }).secret
    process.env.GML_SECRET_KEY_PREVIOUS = [process.env.GML_SECRET_KEY_PREVIOUS, legacySeedKey].filter(Boolean).join(',')
    installCheckpointDatabases(createFullRuntime({ store, mode, snapshots: saved, accessGate, restoreVerifier: config.restoreVerifier }))
    await import('./server/index.js')
  }
  if (!missing.size) return launch(snapshots)
  if (!checkpointAccounts.every(code => hasCloudVerifier(config.expectedDigests?.[code]))) {
    throw new Error('Snapshot digests are required for a fresh deployment')
  }
  for (const code of checkpointAccounts) {
    if (snapshots[code] && snapshots[code].digest !== config.expectedDigests[code]) {
      throw new Error('Existing checkpoint does not match the staged restore')
    }
  }

  let transitioning = false
  const setup = createRestoreSetup({ accessGate, store, mode, restoreVerifier: config.restoreVerifier, expectedDigests: config.expectedDigests, missing, onComplete() {
    if (transitioning) return
    transitioning = true
    server.close(async error => {
      if (error) return failed(error)
      try { await launch(await loadSnapshots(store)) } catch (cause) { failed(cause) }
    })
  } })
  const server = setup.listen(config.port, config.host, () => console.log('[gml] ERP 云端等待迁入原账套'))
  server.on('error', failed)
}

function failed(error) {
  const code = /^CLOUD_[A-Z_]+$/.test(error?.code ?? '') ? error.code : 'CLOUD_STARTUP_FAILED'
  console.error(`[gml] ${code}`)
  process.exitCode = 1
}

await start().catch(failed)
