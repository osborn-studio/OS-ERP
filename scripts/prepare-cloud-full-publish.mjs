/**
 * ============================================================================
 * 文件标识：scripts/prepare-cloud-full-publish.mjs ｜ ERP 全量云端运行包
 * ============================================================================
 * 【职责】封装完整前端、后端、锁定的生产依赖和 Node 22 Linux SQLite 兼容组件。
 * 【边界】发布目录只含应用和表结构，账套数据与部署凭据通过运行时渠道导入。
 */
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const root = await fs.realpath(fileURLToPath(new URL('../', import.meta.url)))
const registry = 'https://registry.npmjs.org'
const addonVersion = '11.10.0'
const nativeAbi = '127'
const addonLoaderSha256 = '50fe0b490f29174d961c4d1ae54f22973447ff1255fd710e785d201c0ebfb4d0'
const variants = [
  { name: 'linux-x64', machine: 62, sha256: 'ea6a09d12d43cca31782ab0e09ecf442b8e2a49f5a02b219f5f117a6601ed306' },
  { name: 'linux-arm64', machine: 183, sha256: '7bdf1d50d7ba21f91a4d3c31da7b1acc1c10d7ef51dd887a6e07d851a75388da' },
  { name: 'linuxmusl-x64', machine: 62, sha256: 'ce9e2a28b09204e46959202b1fdfc58862fee681452efb3564575935b1532b03' },
  { name: 'linuxmusl-arm64', machine: 183, sha256: '73cb074192819962f903d8d209d6fee86df7e85f84833467c011a8e076b74805' }
]
const entrypoint = 'server-cloud-full.mjs'
const sources = ['dist', 'server', entrypoint, 'package-lock.json', 'LICENSE', 'THIRD_PARTY_NOTICES.md']
const buildSource = ['server', 'src', 'public', entrypoint, 'package.json', 'package-lock.json', 'vite.config.ts']
const accountSets = ['cosmetic', 'food', 'apparel']
const sha256 = value => createHash('sha256').update(value).digest('hex')

function isWithin(directory, target) {
  const relative = path.relative(directory, target)
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))
}

function prohibitedName(name) {
  return /^(?:\.env(?:\..*)?|\.npmrc|\.git|\.DS_Store|node_modules|backups|uploads)$/i.test(name) ||
    /\.(?:db|sqlite|sqlite3)(?:[-.].*)?$|\.(?:pem|pfx|key|log)$/i.test(name)
}

async function checkTree(file, { dependency = false } = {}) {
  const stat = await fs.lstat(file)
  const name = path.basename(file)
  if ((!dependency || name !== 'node_modules') && prohibitedName(name)) throw new Error(`发布包中发现受限文件 ${name}`)
  if (stat.isDirectory()) {
    for (const entry of await fs.readdir(file)) await checkTree(path.join(file, entry), { dependency })
  } else if (!stat.isFile()) {
    throw new Error(`发布包要求普通文件，找到 ${name}`)
  }
}

function requireCommand(result, message) {
  if (result.error || result.status !== 0) throw new Error(message)
  return result.stdout
}

async function loadAddon(variant, addonDir) {
  const name = `better-sqlite3-v${addonVersion}-node-v${nativeAbi}-${variant.name}.tar.gz`
  let archive
  if (addonDir) {
    const file = path.join(addonDir, name)
    if (!(await fs.lstat(file)).isFile()) throw new Error(`本机原生组件必须是普通文件 ${name}`)
    archive = await fs.readFile(file)
  } else {
    const url = `https://github.com/WiseLibs/better-sqlite3/releases/download/v${addonVersion}/${name}`
    const response = await fetch(url, { signal: AbortSignal.timeout(60_000) })
    if (!response.ok) throw new Error(`官方原生组件下载失败 ${name} (${response.status})`)
    archive = Buffer.from(await response.arrayBuffer())
  }
  if (sha256(archive) !== variant.sha256) throw new Error(`官方原生组件 SHA-256 不匹配 ${name}`)

  // 仅从经过校验的上游归档中读取固定文件，不解包其它文件或归档路径。
  const binary = requireCommand(spawnSync('tar', ['-xzOf', '-', 'build/Release/better_sqlite3.node'], {
    input: archive, maxBuffer: 12 * 1024 * 1024, timeout: 15_000
  }), `无法读取原生组件 ${name}`)
  if (binary.length < 64 || !binary.subarray(0, 6).equals(Buffer.from([127, 69, 76, 70, 2, 1])) ||
      binary.readUInt16LE(18) !== variant.machine) {
    throw new Error(`原生组件的 Linux ELF 架构不匹配 ${name}`)
  }
  return [variant.name, binary]
}

async function readNpmMetadata() {
  const metadata = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'))
  const lock = JSON.parse(await fs.readFile(path.join(root, 'package-lock.json'), 'utf8'))
  if (lock.packages['node_modules/better-sqlite3']?.version !== addonVersion) {
    throw new Error('better-sqlite3 锁定版本发生变化，需重新确认官方二进制及校验值')
  }
  for (const info of Object.values(lock.packages)) {
    if (!info.resolved) continue
    const url = new URL(info.resolved)
    if (url.origin !== registry || url.username || url.password || url.search || !info.integrity) {
      throw new Error('运行包只接受来自公共 npm 仓库并带完整性校验的锁定依赖')
    }
  }
  return { ...metadata, scripts: { start: `node ${entrypoint}` } }
}

async function selectLinuxLibcInPackage(target) {
  const loader = path.join(target, 'node_modules/better-sqlite3/lib/database.js')
  const original = await fs.readFile(loader, 'utf8')
  const top = 'let DEFAULT_ADDON;'
  const binding = "const nativeBinding = 'nativeBinding' in options ? options.nativeBinding : null;"
  if (sha256(original) !== addonLoaderSha256 || original.split(top).length !== 2 || original.split(binding).length !== 2) {
    throw new Error('better-sqlite3 原生加载器与锁定版本不匹配')
  }
  const defaultBinding = `const CLOUD_MUSL_BINDING = process.platform === 'linux' && require('detect-libc').familySync() === 'musl'
  ? path.join(__dirname, 'binding', 'node-v' + process.versions.modules + '-linuxmusl-' + process.arch, 'better_sqlite3.node')
  : null;`
  // glibc follows the upstream bindings search. musl selects its separately verified build.
  const patched = original.replace(top, `${top}\n${defaultBinding}`)
    .replace(binding, "const nativeBinding = ('nativeBinding' in options ? options.nativeBinding : null) ?? CLOUD_MUSL_BINDING;")
  await fs.writeFile(loader, patched)
}

function sourceCommit() {
  const options = { cwd: root, encoding: 'utf8' }
  const head = requireCommand(spawnSync('git', ['rev-parse', '--verify', 'HEAD'], options), '部署包需要可核验的 Git 版本').trim()
  if (!/^[a-f0-9]{40}$/.test(head)) throw new Error('部署包的 Git 版本格式无效')
  const changes = requireCommand(spawnSync('git', ['status', '--porcelain', '--untracked-files=all', '--', ...buildSource], options), '无法检查部署源码版本')
  if (changes.trim()) throw new Error('部署包须使用已提交的完整前后端源码')
  return head
}

async function readDeployment(values) {
  if (!values.manifest && !values['operator-keys']) return null
  if (!path.isAbsolute(values.manifest || '') || !path.isAbsolute(values['operator-keys'] || '')) {
    throw new Error('部署清单与运维钥匙文件均需提供绝对路径')
  }
  const stat = await fs.lstat(values.manifest)
  if (!stat.isFile() || stat.size > 128 * 1024) throw new Error('迁移清单必须是普通且有界的清单文件')
  let records
  try { records = JSON.parse(await fs.readFile(values.manifest, 'utf8')).accounts } catch { throw new Error('迁移清单格式无效') }
  if (!Array.isArray(records) || records.length !== accountSets.length) throw new Error('迁移清单必须覆盖全部账套')
  const expectedDigests = {}
  for (const account of accountSets) {
    const matches = records.filter(record => record?.accountSet === account)
    const digest = matches[0]?.sha256
    if (matches.length !== 1 || typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) throw new Error(`迁移清单缺少有效账套摘要 ${account}`)
    expectedDigests[account] = digest
  }
  const operatorPath = path.join(await fs.realpath(path.dirname(values['operator-keys'])), path.basename(values['operator-keys']))
  if (isWithin(root, operatorPath)) throw new Error('运维钥匙文件须保存于源码仓库外')
  const keys = { accessKey: randomBytes(32).toString('hex'), restoreKey: randomBytes(32).toString('hex') }
  const config = {
    host: '0.0.0.0', buildSha: sourceCommit(), accessVerifier: sha256(keys.accessKey),
    restoreVerifier: sha256(keys.restoreKey), expectedDigests
  }
  return { config, keys, operatorPath }
}

async function main() {
  const { values } = parseArgs({ options: {
    out: { type: 'string' }, 'addons-dir': { type: 'string' }, manifest: { type: 'string' }, 'operator-keys': { type: 'string' }
  } })
  if (!values.out || !path.isAbsolute(values.out)) {
    throw new Error('用法 node scripts/prepare-cloud-full-publish.mjs --out <新绝对路径> [--addons-dir <官方归档目录>] [--manifest <迁移清单> --operator-keys <独立的运维钥匙路径>]')
  }
  if (process.versions.modules !== nativeAbi || process.versions.node.split('.')[0] !== '22') {
    throw new Error('发布包在 Node.js 22（模块 ABI 127）下构建')
  }

  const target = path.join(await fs.realpath(path.dirname(values.out)), path.basename(values.out))
  if (isWithin(root, target) && !isWithin(path.join(root, '.qw-pages'), target)) {
    throw new Error('仓库内的发布目录须位于 .qw-pages 中')
  }
  for (const name of sources) await checkTree(path.join(root, name))
  await fs.access(path.join(root, 'dist/index.html'))
  await fs.access(path.join(root, 'server/cloud/checkpoint-schema.sql'))
  const metadata = await readNpmMetadata()
  const deployment = await readDeployment(values)
  if (deployment && isWithin(target, deployment.operatorPath)) throw new Error('运维钥匙文件不得置于发布目录中')

  await fs.mkdir(target, { mode: 0o700 })
  let wroteOperatorKeys = false
  try {
    const addons = await Promise.all(variants.map(variant => loadAddon(variant, values['addons-dir'])))
    for (const name of sources) {
      await fs.cp(path.join(root, name), path.join(target, name), { recursive: true, errorOnExist: true, force: false })
    }
    await fs.writeFile(path.join(target, 'package.json'), `${JSON.stringify(metadata, null, 2)}\n`, { flag: 'wx' })

    const npmArgs = [
      'ci', '--omit=dev', '--ignore-scripts', '--bin-links=false', '--no-audit', '--no-fund',
      `--registry=${registry}`, '--userconfig=/dev/null', `--globalconfig=${path.join(target, '.cloud-global-npm-config')}`
    ]
    const npmEntrypoint = process.env.npm_execpath
    const npmEnv = Object.fromEntries(Object.entries(process.env)
      .filter(([key]) => !/^(?:npm_config_|node_auth_token$|npm_token$|node_options$)/i.test(key)))
    const npmOptions = { cwd: target, env: npmEnv, stdio: 'inherit', timeout: 120_000 }
    const result = npmEntrypoint && path.isAbsolute(npmEntrypoint)
      ? spawnSync(process.execPath, [npmEntrypoint, ...npmArgs], npmOptions)
      : spawnSync('npm', npmArgs, npmOptions)
    requireCommand(result, '锁定的生产依赖安装失败')

    for (const [name, binary] of addons) {
      const folder = path.join(target, 'node_modules/better-sqlite3/lib/binding', `node-v${nativeAbi}-${name}`)
      await fs.mkdir(folder, { recursive: true })
      await fs.writeFile(path.join(folder, 'better_sqlite3.node'), binary, { flag: 'wx' })
    }
    await selectLinuxLibcInPackage(target)
    await checkTree(path.join(target, 'node_modules'), { dependency: true })
    requireCommand(spawnSync(process.execPath, ['--check', entrypoint], { cwd: target }), '云端入口未通过 Node.js 语法检查')
    if (deployment) {
      await fs.writeFile(path.join(target, 'cloud-full-deployment.json'), `${JSON.stringify(deployment.config, null, 2)}\n`, { flag: 'wx' })
      const handle = await fs.open(deployment.operatorPath, 'wx', 0o600)
      wroteOperatorKeys = true
      try {
        await handle.writeFile(`${JSON.stringify(deployment.keys, null, 2)}\n`)
        await handle.sync()
      } finally { await handle.close() }
    }
    console.log(JSON.stringify({ output: target, entrypoint, nativeAbi, targets: variants.map(variant => variant.name) }))
  } catch (error) {
    // 仅清理本次由独占 mkdir 创建且尚未通过检查的目录。
    await fs.rm(target, { recursive: true, force: true })
    if (wroteOperatorKeys) await fs.rm(deployment.operatorPath, { force: true })
    throw error
  }
}

await main()
