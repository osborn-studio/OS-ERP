/**
 * ============================================================================
 * 文件标识：src/pages/CloudWorkspace.tsx ｜ 云端采购对账只读验证页
 * ============================================================================
 * 【职责】独立账套登录、采购对账查询及详情；Bearer 令牌仅保留在 React 内存。
 * 【入口】/cloud；仅使用 /api/cloud，不依赖原 ERP 登录态。
 * 【边界】业务请求只有 GET；POST 仅用于登录，不提供新增、确认或过账操作。
 */
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { FileSearch, LogOut, RefreshCw, Search, ShieldCheck } from 'lucide-react'
import { Card, Modal, Pagination, Table } from '../components/ui'

type AccountSet = { code: string; name: string }
type CloudUser = { accountSet: string; name: string; role: string }
type Session = { token: string; user: CloudUser }
type Health = { storage: unknown; edition: string; module: string; readOnly: boolean }
type Amount = number | string | null | undefined
type Totals = { system_amount?: Amount; supplier_amount?: Amount; diff_amount?: Amount }
type SourceLine = {
  id?: number | string; source_type?: string; doc_no?: string; business_date?: string | null
  order_no?: string | null; system_qty?: Amount; system_amount?: Amount
}
type ReconciliationLine = SourceLine & {
  supplier_qty?: Amount; supplier_amount?: Amount; diff_qty?: Amount; diff_amount?: Amount
  status?: string; source_docs?: SourceLine[]
}
type Reconciliation = {
  id: number | string; doc_no: string; supplier_name: string; warehouse_name: string
  match_mode: string; period_start: string; period_end: string; status: string
  revision?: number; totals?: Totals; lines?: ReconciliationLine[]
}
type ListResult = { list: Reconciliation[]; total: number; page: number; pageSize: number }
type Column<T> = { key: string; title: string; width?: number; align?: 'left' | 'right' | 'center'; render?: (row: T, index: number) => ReactNode }

const PAGE_SIZE = 20
const RECORD_STATUSES = [
  { value: 'draft', label: '草稿' }, { value: 'difference', label: '有差异' }, { value: 'confirmed', label: '已确认' }
]
const STATUS_LABELS: Record<string, string> = {
  draft: '草稿', difference: '有差异', confirmed: '已确认', matched: '一致',
  system_only: '仅 ERP 有', supplier_only: '仅供应商有', different: '数量或金额不同'
}
const MODE_LABELS: Record<string, string> = { document: '按单据', daily: '按日净额' }
const SOURCE_LABELS: Record<string, string> = { receipt: '入库', return: '退货', daily: '日净额' }
const ROLE_LABELS: Record<string, string> = {
  admin: '系统管理员', boss: '经营管理', scm: '供应链', purchase: '采购',
  warehouse: '仓储', finance: '财务', viewer: '只读用户'
}

const object = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
const text = (value: unknown, fallback = '—') => typeof value === 'string' && value.trim() ? value : fallback
const numeric = (value: Amount) => value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value)
const money = (value: Amount) => { const amount = numeric(value); return amount === null ? '—' : `¥${amount.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` }
const quantity = (value: Amount) => { const amount = numeric(value); return amount === null ? '—' : amount.toLocaleString('zh-CN', { maximumFractionDigits: 6 }) }

class CloudApiError extends Error {
  constructor(message: string, public status: number) { super(message) }
}

async function request<T>(path: string, options: { token?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (options.token) headers.Authorization = `Bearer ${options.token}`
  if (options.body !== undefined) headers['Content-Type'] = 'application/json'
  if (options.body !== undefined && path !== '/login') throw new Error('此页面仅支持读取业务数据')
  let response: Response
  try {
    response = await fetch(`/api/cloud${path}`, {
      method: options.body === undefined ? 'GET' : 'POST', headers, signal: options.signal,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      credentials: 'omit', cache: 'no-store', redirect: 'error'
    })
  } catch (error) {
    if (options.signal?.aborted) throw error
    throw new CloudApiError('无法连接云端服务，请检查网络后重试', 0)
  }
  let payload: unknown
  try { payload = await response.json() } catch { throw new CloudApiError('服务返回的数据格式无法识别，请重试', response.status) }
  const envelope = object(payload)
  if (!response.ok || envelope?.success === false) {
    const nested = object(envelope?.error)
    const message = text(envelope?.message, '') || text(nested?.message, '') || text(envelope?.error, '')
    throw new CloudApiError(message || (response.status === 401 ? '登录已失效，请重新登录' : response.status === 403 ? '当前账号没有此数据的查看权限' : '读取失败，请稍后重试'), response.status)
  }
  return (envelope?.success === true && Object.prototype.hasOwnProperty.call(envelope, 'data') ? envelope.data : payload) as T
}

function Badge({ value }: { value?: string }) {
  const tone = value === 'confirmed' || value === 'matched' ? 'bg-green-50 text-green-700'
    : value === 'difference' || value === 'different' ? 'bg-amber-50 text-amber-800'
      : value === 'system_only' || value === 'supplier_only' ? 'bg-orange-50 text-orange-800' : 'bg-slate-100 text-slate-600'
  return <span className={`tag ${tone}`}>{value ? STATUS_LABELS[value] || value : '—'}</span>
}

function storageLabel(value: unknown) {
  if (typeof value !== 'string') return '由云端服务提供'
  const labels: Record<string, string> = { 'postgresql-broker': 'PostgreSQL · 平台 Broker', 'postgresql-rest': 'PostgreSQL · REST', broker: '平台 Broker', rest: 'PostgreSQL 兼容 REST', supabase: 'PostgreSQL 兼容 REST', memory: '内存预览', unconfigured: '待配置' }
  return labels[value] || value.replace(/[\r\n]/g, '').slice(0, 60)
}

export default function CloudWorkspace() {
  const [health, setHealth] = useState<Health | null>(null)
  const [healthError, setHealthError] = useState('')
  const [healthLoading, setHealthLoading] = useState(true)
  const [accountSets, setAccountSets] = useState<AccountSet[]>([])
  const [accountSet, setAccountSet] = useState('')
  const [accountError, setAccountError] = useState('')
  const [accountLoading, setAccountLoading] = useState(true)
  const [setupRevision, setSetupRevision] = useState(0)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [loginError, setLoginError] = useState('')
  const [loginBusy, setLoginBusy] = useState(false)
  const [session, setSession] = useState<Session | null>(null)
  const sessionRef = useRef<Session | null>(null)
  const loginSequence = useRef(0)
  const loginController = useRef<AbortController | null>(null)
  const [notice, setNotice] = useState('')
  const [statusDraft, setStatusDraft] = useState('')
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(1)
  const [records, setRecords] = useState<Reconciliation[]>([])
  const [total, setTotal] = useState(0)
  const [listLoading, setListLoading] = useState(false)
  const [listError, setListError] = useState('')
  const [listRevision, setListRevision] = useState(0)
  const listSequence = useRef(0)
  const [selectedId, setSelectedId] = useState<number | string | null>(null)
  const [detail, setDetail] = useState<Reconciliation | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [detailRevision, setDetailRevision] = useState(0)
  const detailSequence = useRef(0)
  const readOnlyReady = health?.readOnly === true && health.module === 'purchase_reconciliation'

  const clearSession = (message: string) => {
    sessionRef.current = null
    loginSequence.current++; listSequence.current++; detailSequence.current++
    loginController.current?.abort()
    setSession(null); setRecords([]); setTotal(0); setSelectedId(null); setDetail(null)
    setListError(''); setDetailError(''); setListLoading(false); setDetailLoading(false)
    setPassword(''); setUsername(''); setLoginError(''); setLoginBusy(false)
    setStatus(''); setStatusDraft(''); setPage(1); setNotice(message)
  }

  useEffect(() => () => { loginSequence.current++; loginController.current?.abort(); sessionRef.current = null }, [])

  useEffect(() => {
    const controller = new AbortController()
    setHealthLoading(true); setHealthError('')
    request<Health>('/health', { signal: controller.signal }).then(value => {
      if (controller.signal.aborted) return
      if (!value || value.readOnly !== true || value.module !== 'purchase_reconciliation') throw new Error('当前服务未提供采购对账只读验证入口')
      setHealth(value)
    }).catch(error => { if (!controller.signal.aborted) { setHealth(null); setHealthError(error instanceof Error ? error.message : '服务状态读取失败') } })
      .finally(() => { if (!controller.signal.aborted) setHealthLoading(false) })
    setAccountLoading(true); setAccountError('')
    request<unknown>('/account-sets', { signal: controller.signal }).then(value => {
      if (controller.signal.aborted) return
      if (!Array.isArray(value)) throw new Error('账套目录格式无法识别')
      const seen = new Set<string>()
      const sets = value.flatMap(item => {
        const row = object(item)
        if (typeof row?.code !== 'string' || !row.code.trim() || typeof row.name !== 'string' || !row.name.trim() || seen.has(row.code)) return []
        seen.add(row.code)
        return [{ code: row.code, name: row.name }]
      })
      setAccountSets(sets)
      setAccountSet(current => sets.some(item => item.code === current) ? current : sets[0]?.code || '')
      if (!sets.length) setAccountError('当前没有可用账套，请联系管理员')
    }).catch(error => { if (!controller.signal.aborted) { setAccountSets([]); setAccountSet(''); setAccountError(error instanceof Error ? error.message : '账套读取失败') } })
      .finally(() => { if (!controller.signal.aborted) setAccountLoading(false) })
    return () => controller.abort()
  }, [setupRevision])

  const login = async (event: FormEvent) => {
    event.preventDefault()
    if (loginBusy || !readOnlyReady || healthLoading || accountLoading || accountError || !accountSets.some(item => item.code === accountSet)) return
    const sequence = ++loginSequence.current
    const controller = new AbortController()
    loginController.current?.abort(); loginController.current = controller
    setLoginBusy(true); setLoginError(''); setNotice('')
    try {
      const value = await request<Session>('/login', { body: { accountSet, username: username.trim(), password }, signal: controller.signal })
      if (sequence !== loginSequence.current || controller.signal.aborted) return
      if (typeof value?.token !== 'string' || !value.token || !value.user || typeof value.user.accountSet !== 'string' || typeof value.user.name !== 'string' || typeof value.user.role !== 'string') throw new Error('登录响应缺少有效会话，请重试')
      sessionRef.current = value; setSession(value); setPassword(''); setPage(1)
      setNotice('登录成功，已进入采购对账只读页面')
    } catch (error) {
      if (sequence === loginSequence.current && !controller.signal.aborted) setLoginError(error instanceof Error ? error.message : '登录失败，请重试')
    } finally { if (sequence === loginSequence.current && !controller.signal.aborted) setLoginBusy(false) }
  }

  useEffect(() => {
    if (!session) return
    const controller = new AbortController(), sequence = ++listSequence.current
    setListLoading(true); setListError(''); setRecords([]); setTotal(0)
    const query = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) })
    if (status) query.set('status', status)
    request<ListResult>(`/purchase/reconciliations?${query}`, { token: session.token, signal: controller.signal }).then(value => {
      if (controller.signal.aborted || sequence !== listSequence.current || sessionRef.current !== session) return
      if (!Array.isArray(value?.list) || !Number.isFinite(Number(value.total)) || Number(value.total) < 0) throw new Error('对账列表格式无法识别，请重试')
      setRecords(value.list); setTotal(Number(value.total))
      const serverPage = Number(value.page)
      if (Number.isInteger(serverPage) && serverPage > 0 && serverPage !== page) setPage(serverPage)
    }).catch(error => {
      if (controller.signal.aborted || sequence !== listSequence.current || sessionRef.current !== session) return
      if (error instanceof CloudApiError && error.status === 401) clearSession('登录已失效，请重新登录')
      else setListError(error instanceof Error ? error.message : '对账列表读取失败')
    }).finally(() => { if (!controller.signal.aborted && sequence === listSequence.current && sessionRef.current === session) setListLoading(false) })
    return () => controller.abort()
  }, [session, page, status, listRevision])

  useEffect(() => {
    if (!session || selectedId === null) return
    const controller = new AbortController(), sequence = ++detailSequence.current
    setDetail(null); setDetailLoading(true); setDetailError('')
    request<Reconciliation>(`/purchase/reconciliations/${encodeURIComponent(String(selectedId))}`, { token: session.token, signal: controller.signal }).then(value => {
      if (controller.signal.aborted || sequence !== detailSequence.current || sessionRef.current !== session) return
      if (!value || (typeof value.id !== 'string' && typeof value.id !== 'number') || !Array.isArray(value.lines)) throw new Error('对账详情格式无法识别，请重试')
      setDetail(value)
    }).catch(error => {
      if (controller.signal.aborted || sequence !== detailSequence.current || sessionRef.current !== session) return
      if (error instanceof CloudApiError && error.status === 401) clearSession('登录已失效，请重新登录')
      else setDetailError(error instanceof Error ? error.message : '对账详情读取失败')
    }).finally(() => { if (!controller.signal.aborted && sequence === detailSequence.current && sessionRef.current === session) setDetailLoading(false) })
    return () => controller.abort()
  }, [session, selectedId, detailRevision])

  const openDetail = (row: Reconciliation) => { setDetail(null); setDetailError(''); setDetailLoading(true); setSelectedId(row.id); setDetailRevision(value => value + 1) }
  const currentAccountName = accountSets.find(item => item.code === session?.user.accountSet)?.name || session?.user.accountSet || ''
  const columns: Column<Reconciliation>[] = [
    { key: 'doc_no', title: '对账单号', width: 160 },
    { key: 'supplier_name', title: '供应商', width: 180 },
    { key: 'warehouse_name', title: '仓库', width: 150 },
    { key: 'period', title: '对账期间', width: 205, render: row => `${text(row.period_start)} 至 ${text(row.period_end)}` },
    { key: 'match_mode', title: '对账方式', width: 110, render: row => MODE_LABELS[row.match_mode] || text(row.match_mode) },
    { key: 'status', title: '状态', width: 95, render: row => <Badge value={row.status} /> },
    { key: 'system_amount', title: 'ERP 净额', width: 130, align: 'right', render: row => money(row.totals?.system_amount) },
    { key: 'supplier_amount', title: '供应商净额', width: 130, align: 'right', render: row => money(row.totals?.supplier_amount) },
    { key: 'diff_amount', title: '差额', width: 120, align: 'right', render: row => money(row.totals?.diff_amount) },
    { key: 'action', title: '操作', width: 100, render: row => <button type="button" className="link text-sm" onClick={event => { event.stopPropagation(); openDetail(row) }}>查看详情</button> }
  ]

  return <div className="cloud-workspace min-h-screen bg-slate-50 px-4 py-5 sm:px-6 sm:py-7 text-slate-800">
    <header className="suite-page-heading">
      <div><p className="text-sm font-medium text-brand-700 mb-1">伴圆 ERP · 云端预览</p><h1 className="suite-page-title">采购对账</h1><p className="suite-page-description">查询对账单、核对差异与查看来源明细。当前入口仅供只读验证。</p></div>
      <div className="suite-toolbar"><span className="tag bg-brand-50 text-brand-700"><ShieldCheck size={14} className="mr-1" />只读</span></div>
    </header>

    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm">
      <div role={healthError ? 'alert' : 'status'} className={healthError ? 'text-red-700' : 'text-slate-600'}>{healthLoading ? '正在读取云端服务状态…' : healthError || `采购对账只读服务 · ${storageLabel(health?.storage)}`}</div>
      <button type="button" className="btn-ghost btn-sm" onClick={() => setSetupRevision(value => value + 1)} disabled={healthLoading || accountLoading}><RefreshCw size={13} />重新检查</button>
    </div>
    {notice && <p role="status" className="mb-4 rounded-lg border border-brand-200 bg-brand-50 px-4 py-3 text-sm text-brand-800">{notice}</p>}

    {!session ? <Card className="w-full sm:max-w-lg">
      <h2 className="text-lg font-semibold mb-1">登录云端账套</h2><p className="text-sm text-slate-600 mb-5">选择账套，使用有权查看采购对账的账号登录。</p>
      <form className="space-y-4" onSubmit={login}>
        <label className="block text-sm text-slate-700"><span className="block mb-1.5">账套</span><select className="input" value={accountSet} onChange={event => { setAccountSet(event.target.value); setPassword(''); setLoginError('') }} disabled={accountLoading || loginBusy || !!accountError || !accountSets.length} required>
          {!accountSets.length && <option value="">{accountLoading ? '正在读取账套…' : '暂无可用账套'}</option>}{accountSets.map(item => <option key={item.code} value={item.code}>{item.name}</option>)}
        </select></label>
        {accountError && <div role="alert" className="text-sm text-red-700">{accountError} <button type="button" className="link" onClick={() => setSetupRevision(value => value + 1)} disabled={accountLoading}>重试</button></div>}
        <label className="block text-sm text-slate-700"><span className="block mb-1.5">账号</span><input className="input" autoComplete="username" value={username} onChange={event => setUsername(event.target.value)} required disabled={loginBusy} /></label>
        <label className="block text-sm text-slate-700"><span className="block mb-1.5">密码</span><input className="input" type="password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} required disabled={loginBusy} /></label>
        {loginError && <p role="alert" className="text-sm text-red-700">{loginError}</p>}
        <button type="submit" className="btn-primary w-full" disabled={loginBusy || healthLoading || !readOnlyReady || accountLoading || !!accountError || !accountSet || !username.trim() || !password} aria-busy={loginBusy || undefined}>{loginBusy ? '登录中…' : '登录并查看对账'}</button>
      </form>
    </Card> : <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm"><strong>{currentAccountName}</strong><span>{session.user.name}</span><span className="text-slate-600">{ROLE_LABELS[session.user.role] || session.user.role}</span></div>
        <button type="button" className="btn-ghost btn-sm" onClick={() => clearSession('已退出当前云端页面')}><LogOut size={14} />退出</button>
      </div>
      <form className="card mb-4 flex flex-wrap items-end gap-3 p-4" onSubmit={event => { event.preventDefault(); setStatus(statusDraft); setPage(1); setListRevision(value => value + 1) }} aria-label="采购对账筛选">
        <label className="text-sm text-slate-700"><span className="block mb-1.5">对账状态</span><select className="input !w-44 max-w-full" value={statusDraft} onChange={event => setStatusDraft(event.target.value)}><option value="">全部状态</option>{RECORD_STATUSES.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
        <button type="submit" className="btn-primary"><Search size={14} />查询</button>
        <button type="button" className="btn-ghost" onClick={() => { setStatusDraft(''); setStatus(''); setPage(1); setListRevision(value => value + 1) }}>重置</button>
        <button type="button" className="btn-ghost sm:ml-auto" onClick={() => setListRevision(value => value + 1)} disabled={listLoading}><RefreshCw size={14} className={listLoading ? 'animate-spin' : ''} />刷新</button>
      </form>
      {listError && <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"><span>{listError}</span><button type="button" className="btn-ghost btn-sm" onClick={() => setListRevision(value => value + 1)}>重试</button></div>}
      <Card pad={false}>
        <div className="suite-result-bar border-b border-slate-200"><span>对账单列表 · {listLoading ? '正在加载…' : `共 ${total.toLocaleString('zh-CN')} 条`}</span><span role="status">{statusDraft !== status ? '筛选已修改，点击查询应用' : status ? `当前状态：${STATUS_LABELS[status]}` : '全部状态'}</span></div>
        <Table columns={columns} data={records} loading={listLoading} onRowClick={openDetail} empty={listError ? '数据尚未读取成功，请重试' : status ? '没有符合当前状态的对账单' : '当前账套暂无可查看的对账单'} />
        {!listLoading && !listError && <Pagination page={page} pageSize={PAGE_SIZE} total={total} onChange={setPage} />}
      </Card>
    </>}

    <Modal open={session !== null && selectedId !== null} title={detail ? `采购对账 · ${detail.doc_no}` : '采购对账详情'} width={1240} onClose={() => { setSelectedId(null); setDetail(null) }} footer={<button type="button" className="btn-ghost" onClick={() => { setSelectedId(null); setDetail(null) }}>关闭</button>}>
      {detailLoading && <p role="status" className="py-12 text-center text-sm text-slate-600">正在读取对账详情…</p>}
      {detailError && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">{detailError}<button type="button" className="btn-ghost btn-sm ml-3" onClick={() => setDetailRevision(value => value + 1)}>重试</button></div>}
      {detail && !detailLoading && !detailError && <ReconciliationDetail record={detail} />}
    </Modal>
  </div>
}

function ReconciliationDetail({ record }: { record: Reconciliation }) {
  const columns: Column<ReconciliationLine>[] = [
    { key: 'source_type', title: '类型', width: 90, render: line => SOURCE_LABELS[line.source_type || ''] || text(line.source_type) },
    { key: 'doc_no', title: record.match_mode === 'daily' ? '业务日期' : '单据号', width: 155, render: line => text(line.doc_no) },
    { key: 'order_no', title: '采购订单', width: 150, render: line => text(line.order_no) },
    { key: 'system_qty', title: 'ERP 数量', width: 110, align: 'right', render: line => quantity(line.system_qty) },
    { key: 'supplier_qty', title: '供应商数量', width: 110, align: 'right', render: line => quantity(line.supplier_qty) },
    { key: 'diff_qty', title: '数量差', width: 100, align: 'right', render: line => quantity(line.diff_qty) },
    { key: 'system_amount', title: 'ERP 净额', width: 125, align: 'right', render: line => money(line.system_amount) },
    { key: 'supplier_amount', title: '供应商净额', width: 125, align: 'right', render: line => money(line.supplier_amount) },
    { key: 'diff_amount', title: '金额差', width: 120, align: 'right', render: line => money(line.diff_amount) },
    { key: 'status', title: '匹配结果', width: 160, render: line => <Badge value={line.status} /> },
    { key: 'source_docs', title: '来源单据', width: 180, render: line => Array.isArray(line.source_docs) && line.source_docs.length > 0 ? <details><summary className="link cursor-pointer">查看 {line.source_docs.length} 张</summary><ul className="mt-2 space-y-2">{line.source_docs.map((source, index) => <li key={source.id ?? `${source.doc_no}-${index}`} className="text-xs"><span className="block">{text(source.doc_no)}</span><span className="text-slate-500">{text(source.business_date)} · {money(source.system_amount)}</span></li>)}</ul></details> : '—' }
  ]
  return <div className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3"><span className="inline-flex items-center gap-2 text-sm text-slate-600"><FileSearch size={16} />对账记录详情 · 只读</span><Badge value={record.status} /></div>
    <dl className="grid grid-cols-1 gap-x-6 gap-y-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
      {[
        ['对账单号', record.doc_no], ['供应商', record.supplier_name], ['仓库', record.warehouse_name],
        ['对账期间', `${text(record.period_start)} 至 ${text(record.period_end)}`], ['对账方式', MODE_LABELS[record.match_mode] || record.match_mode],
        ['记录版本', record.revision == null ? '—' : String(record.revision)]
      ].map(([label, value]) => <div key={label} className="min-w-0"><dt className="mb-1 text-slate-500">{label}</dt><dd className="break-words font-medium">{text(value)}</dd></div>)}
    </dl>
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">{[
      ['ERP 净额', record.totals?.system_amount], ['供应商净额', record.totals?.supplier_amount], ['差额（ERP 减供应商）', record.totals?.diff_amount]
    ].map(([label, amount]) => <div key={String(label)} className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3"><div className="text-sm text-slate-600">{label}</div><div className="mt-1 break-words text-xl font-semibold tabular-nums">{money(amount)}</div></div>)}</div>
    <div><h4 className="text-sm font-semibold mb-3">匹配明细 · {record.lines?.length || 0} 行</h4><Table columns={columns} data={record.lines || []} rowKey={(line, index) => line.id ?? `${line.source_type}-${line.doc_no}-${index}`} empty="该对账单暂无明细" /></div>
  </div>
}
