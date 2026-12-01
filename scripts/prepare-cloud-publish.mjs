/**
 * ============================================================================
 * 文件标识：scripts/prepare-cloud-publish.mjs ｜ 生成干净的 ERP 云端先行发布目录
 * ============================================================================
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const args = process.argv.slice(2)
if (args.length && (args.length !== 2 || args[0] !== '--out' || !args[1])) {
  throw new Error('用法：npm run cloud:package -- [--out 新目录]')
}
const out = path.resolve(args[1] || path.join(root, '.qw-pages/publish'))
const layout = [
  ['dist-cloud/index.html', 'dist-cloud/index.html'],
  ['dist-cloud/assets', 'dist-cloud/assets'],
  ['server.mjs', 'server.mjs'],
  ['server/cloud/app.js', 'server/cloud/app.js'],
  ['server/cloud/store.js', 'server/cloud/store.js'],
  ['server/cloud/schema.sql', 'database/schema.sql'],
  ['server/cloud/package.json', 'package.json'],
  ['server/cloud/package-lock.json', 'package-lock.json'],
  ['LICENSE', 'LICENSE'],
  ['THIRD_PARTY_NOTICES.md', 'THIRD_PARTY_NOTICES.md'],
  ['docs/implementation/ERP-cloud.md', 'README.md']
]
for (const [source] of layout) await fs.access(path.join(root, source))
await fs.mkdir(path.dirname(out), { recursive: true })
// 不复用旧发布目录，避免把旧资产、密钥或数据库带入新包。
await fs.mkdir(out)
for (const [source, target] of layout) {
  const destination = path.join(out, target)
  await fs.mkdir(path.dirname(destination), { recursive: true })
  await fs.cp(path.join(root, source), destination, { recursive: true, force: false, errorOnExist: true })
}
console.log(`云端先行发布目录：${out}`)
