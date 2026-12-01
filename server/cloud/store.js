/**
 * ============================================================================
 * 文件标识：server/cloud/store.js ｜ 云端采购对账的 PostgreSQL REST/Broker 读取
 * ============================================================================
 */

const BROKER_KEY = 'qwenwork-runtime-broker'
const DEFAULT_BROKER = 'http://127.0.0.1:9001'
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])
const ACCOUNT_SETS = new Set(['food', 'cosmetic'])
const DISCOVERY_QUERY = { code: 'in.(cosmetic,food)', order: 'code.asc' }
const RECON_FIELDS = 'account_set,id,doc_no,supplier_name,warehouse_name,match_mode,period_start,period_end,status,revision,totals'

export function cloudError(code, message, status = 503) {
  return Object.assign(new Error(message), { code, status })
}

function configError(message) {
  return cloudError('CLOUD_DATABASE_CONFIG', message)
}

function baseUrl(value, { broker = false } = {}) {
  let url
  try { url = new URL(value) } catch { throw configError('数据库服务地址无效') }
  const loopback = LOOPBACK.has(url.hostname)
  if (url.username || url.password || url.hash || url.search ||
      (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
      (broker && (!loopback || url.pathname !== '/'))) {
    throw configError('数据库服务地址不符合 REST/Broker 配置要求')
  }
  return url.href.replace(/\/+$/, '')
}

function headerValue(value) {
  if (!/^[!-~]+$/.test(value || '')) throw configError('数据库服务凭据或实例标识无效')
  return value
}

export function cloudStorageConfig(env = process.env) {
  const rest = [env.ERP_CLOUD_REST_URL, env.ERP_CLOUD_REST_TOKEN, env.ERP_CLOUD_REST_SCHEMA]
  const legacy = [env.SUPABASE_URL, env.SUPABASE_ANON_KEY, env.SUPABASE_INSTANCE_ID]
  if (rest.some(Boolean) && legacy.some(Boolean)) throw configError('请选择一套 PostgreSQL REST 配置')
  if (rest.some(Boolean)) {
    const [url, token, schema] = rest
    if (!url || !token || (schema && !/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(schema))) {
      throw configError('请检查 ERP_CLOUD_REST_URL、ERP_CLOUD_REST_TOKEN 及所选 schema')
    }
    return {
      kind: 'postgresql-rest',
      base: baseUrl(url),
      headers: { Authorization: `Bearer ${headerValue(token)}`, ...(schema ? { 'Accept-Profile': schema } : {}) }
    }
  }
  if (legacy.some(Boolean)) {
    if (!legacy.every(Boolean)) throw configError('千问外部 REST 需要同时提供 SUPABASE_URL、SUPABASE_ANON_KEY、SUPABASE_INSTANCE_ID')
    const [url, token, instance] = legacy
    const base = baseUrl(url)
    if (base.endsWith('/rest/v1')) throw configError('SUPABASE_URL 应为服务根地址')
    const apiKey = headerValue(token)
    return {
      kind: 'postgresql-rest',
      base: `${base}/rest/v1`,
      headers: { apikey: apiKey, Authorization: `Bearer ${apiKey}`, 'X-Instance-ID': headerValue(instance) }
    }
  }
  return {
    kind: 'postgresql-broker',
    base: `${baseUrl(env.QW_DB_BROKER_URL || DEFAULT_BROKER, { broker: true })}/rest/v1`,
    headers: { apikey: BROKER_KEY, Authorization: `Bearer ${BROKER_KEY}` }
  }
}

const eq = value => `eq.${value}`
const contractError = () => cloudError('CLOUD_STORAGE_CONTRACT', '数据库响应不符合云端接口契约')
const unavailable = () => cloudError('CLOUD_STORAGE_UNAVAILABLE', '暂时无法读取云端数据库')

function validateRows(rows, matches) {
  if (!Array.isArray(rows) || rows.some(row => !row || !matches(row))) throw contractError()
  return rows
}

export function createCloudStore({ env = process.env, fetcher = globalThis.fetch } = {}) {
  const config = cloudStorageConfig(env)
  async function read(table, select, query = {}, { count = false } = {}) {
    const url = new URL(`${config.base}/${table}`)
    url.search = new URLSearchParams({ select, ...query }).toString()
    let response
    let rows
    try {
      response = await fetcher(url, {
        method: 'GET',
        headers: { ...config.headers, Accept: 'application/json', ...(count ? { Prefer: 'count=exact' } : {}) },
        redirect: 'error',
        signal: AbortSignal.timeout(5000)
      })
      if (!response.ok) throw unavailable()
      rows = await response.json()
    } catch {
      throw unavailable()
    }
    if (!Array.isArray(rows)) throw contractError()
    if (!count) return rows
    const total = /\/(\d+)$/.exec(response.headers.get('content-range') || '')
    const value = total ? Number(total[1]) : NaN
    if (!Number.isSafeInteger(value) || value < rows.length) throw contractError()
    return { rows, total: value }
  }

  async function accountSets() {
    const rows = await read('erp_cloud_account_sets', 'code,name,enabled', { ...DISCOVERY_QUERY, enabled: eq(true) })
    return validateRows(rows, row => ACCOUNT_SETS.has(row.code) && typeof row.name === 'string' && row.enabled === true)
  }

  async function user(accountSet, username, { withPassword = false } = {}) {
    const fields = 'account_set,username,display_name,role,auth_version,active'
    const rows = await read('erp_cloud_users', withPassword ? `${fields},password_hash` : fields, {
      account_set: eq(accountSet), username: eq(username), limit: '1'
    })
    return validateRows(rows, row => row.account_set === accountSet && row.username === username)[0] ?? null
  }

  function scopeRows(rows, accountSet) {
    return validateRows(rows, row => row.account_set === accountSet && Number.isSafeInteger(Number(row.id)) && Number(row.id) > 0)
      .map(({ account_set, ...row }) => ({ ...row, id: Number(row.id) }))
  }

  return {
    kind: config.kind,
    async probe() {
      await Promise.all([
        accountSets(),
        read('erp_cloud_users', 'account_set,username,display_name,role,password_hash,auth_version,active', { limit: '0' }),
        read('erp_cloud_reconciliations', `${RECON_FIELDS},lines`, { limit: '0' })
      ])
    },
    accountSets,
    user,
    async list(accountSet, { page, pageSize, status }) {
      const { rows, total } = await read('erp_cloud_reconciliations', RECON_FIELDS, {
        account_set: eq(accountSet),
        ...(status ? { status: eq(status) } : {}),
        order: 'id.desc',
        limit: String(pageSize),
        offset: String((page - 1) * pageSize)
      }, { count: true })
      return { list: scopeRows(rows, accountSet), total, page, pageSize }
    },
    async detail(accountSet, id) {
      const rows = await read('erp_cloud_reconciliations', `${RECON_FIELDS},lines`, {
        account_set: eq(accountSet), id: eq(id), limit: '1'
      })
      return scopeRows(validateRows(rows, row => Number(row.id) === id), accountSet)[0] ?? null
    }
  }
}
