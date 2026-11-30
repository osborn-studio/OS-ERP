/**
 * ============================================================================
 * 文件标识：server.mjs ｜ 云端先行版 Node 单进程入口
 * ============================================================================
 */
import { fileURLToPath } from 'node:url'
import { createCloudApp } from './server/cloud/app.js'
import { cloudError, createCloudStore } from './server/cloud/store.js'

try {
  const host = process.env.HOST || '127.0.0.1'
  const port = Number(process.env.PORT || 3000)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw cloudError('CLOUD_PORT_CONFIG', 'PORT 必须为有效端口')
  }
  const store = createCloudStore()
  const app = createCloudApp({
    store, sessionSecret: process.env.ERP_CLOUD_SESSION_SECRET,
    distDir: fileURLToPath(new URL('./dist-cloud/', import.meta.url))
  })
  await store.probe()
  const server = app.listen(port, host, () => console.log(`ERP 云端先行版 ${host}:${port}（${store.kind}，采购对账只读）`))
  server.on('error', () => {
    console.error('ERP 云端进程无法监听端口')
    process.exitCode = 1
  })
  const close = () => server.close(() => { process.exitCode = 0 })
  process.once('SIGINT', close)
  process.once('SIGTERM', close)
} catch (error) {
  const known = /^CLOUD_[A-Z_]+$/.test(error.code || '')
  console.error(known ? `[${error.code}] ${error.message}` : 'ERP 云端先行版启动失败')
  process.exitCode = 1
}
