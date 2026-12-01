/**
 * ============================================================================
 * 文件标识：scripts/import-cloud-full.mjs ｜ 经应用自己的 HTTPS 入口迁入完整账套
 * ============================================================================
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'

const accounts = ['cosmetic', 'food', 'apparel']
const chunkBytes = 384 * 1024
const { values } = parseArgs({ options: { url: { type: 'string' }, 'data-dir': { type: 'string' }, keys: { type: 'string' } } })
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

function secureEndpoint(url) {
  const origin = new URL(url)
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
    throw new Error('ERP 目标必须是独立的 HTTPS 站点根网址')
  }
  return origin.origin
}

async function main() {
  if (!values.url || !path.isAbsolute(values['data-dir'] ?? '') || !path.isAbsolute(values.keys ?? '')) {
    throw new Error('用法：node scripts/import-cloud-full.mjs --url <HTTPS 站点> --data-dir <快照绝对目录> --keys <运维密钥文件绝对路径>')
  }
  const origin = secureEndpoint(values.url)
  const keyInfo = await fs.lstat(values.keys)
  if (!keyInfo.isFile() || keyInfo.nlink !== 1 || (keyInfo.mode & 0o077)) throw new Error('运维密钥文件必须是私有文件')
  const keys = JSON.parse(await fs.readFile(values.keys, 'utf8'))
  if (!/^[a-f0-9]{64}$/.test(keys.accessKey ?? '') || !/^[a-f0-9]{64}$/.test(keys.restoreKey ?? '')) throw new Error('运维密钥格式无效')
  const manifest = JSON.parse(await fs.readFile(path.join(values['data-dir'], 'manifest.json'), 'utf8'))
  if (manifest.format !== 1 || manifest.accounts?.length !== accounts.length) throw new Error('快照清单不完整')
  const scoped = new Map(manifest.accounts.map(entry => [entry.accountSet, entry.sha256]))
  const buffers = new Map()
  for (const code of accounts) {
    const file = path.join(values['data-dir'], `gml_${code}.db`)
    const info = await fs.lstat(file)
    if (!info.isFile() || info.size > 64 * 1024 * 1024) throw new Error('账套快照格式或体积无效')
    const bytes = await fs.readFile(file)
    if (createHash('sha256').update(bytes).digest('hex') !== scoped.get(code)) throw new Error('账套快照与指定发布批次不符')
    buffers.set(code, bytes)
  }
  const headers = { 'X-ERP-Cloud-Access': keys.accessKey, 'X-ERP-Restore-Key': keys.restoreKey }
  function request(route, options = {}, timeoutMs = 35_000) {
    return fetch(`${origin}${route}`, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs), ...options })
  }
  async function receipt() {
    const response = await request('/__erp_migration_receipt', { headers })
    if (!response.ok || !response.headers.get('content-type')?.startsWith('application/json')) {
      await response.body?.cancel()
      return null
    }
    const data = await response.json()
    if (!data?.success || accounts.some(code => !data.accounts?.[code]?.digest)) return null
    return data.accounts
  }
  const publicProbe = await request('/api/openapi.json', { headers: { Accept: 'application/json' } })
  await publicProbe.body?.cancel()
  if (publicProbe.status !== 401) throw new Error('独立 ERP 站点尚未通过匿名访问拒绝检查')
  let verified = await receipt()
  if (!verified) {
    const setup = await request('/', { headers })
    if (!setup.ok || !(await setup.text()).includes('id="restore"')) throw new Error('目标站点尚未进入完整 ERP 迁移流程')
    for (const code of accounts) {
      const bytes = buffers.get(code)
      const uploadHeaders = { ...headers, 'X-ERP-Restore-Nonce': scoped.get(code), 'X-ERP-Restore-Bytes': String(bytes.length) }
      for (let offset = 0, part = 0; offset < bytes.length; offset += chunkBytes, part += 1) {
        const block = await request(`/__erp_restore/${code}/${part}`, {
          method: 'POST', headers: { ...uploadHeaders, 'Content-Type': 'application/octet-stream' }, body: bytes.subarray(offset, offset + chunkBytes)
        })
        if (!block.ok) {
          await block.body?.cancel()
          throw new Error(`账套迁入未确认（${code}，分块 ${part + 1}，HTTP ${block.status}）`)
        }
        const uploaded = await block.json()
        if (!uploaded.success) throw new Error('站点未确认接收快照分块')
        if (uploaded.alreadyRestored) break
      }
      const result = await request(`/__erp_restore/${code}/complete`, { method: 'POST', headers: uploadHeaders }, 55_000)
      if (!result.ok) {
        await result.body?.cancel()
        throw new Error(`账套迁入未确认（${code}，HTTP ${result.status}）`)
      }
      await result.body?.cancel()
    }
    for (let attempt = 0; attempt < 12 && !verified; attempt += 1) {
      await delay(1500)
      try { verified = await receipt() } catch { /* 迁入后 HTTP 入口短暂切换 */ }
    }
  }
  if (!verified || accounts.some(code => verified[code].digest !== scoped.get(code))) {
    throw new Error('尚未确认线上快照与原账套逐文件相同')
  }
  console.log(JSON.stringify({ verified: true, accountSets: Object.fromEntries(accounts.map(code => [code, verified[code].generation])) }))
}

try { await main() }
catch (error) { console.error(error.message); process.exitCode = 1 }
