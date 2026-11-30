/**
 * ============================================================================
 * 文件标识：src/components/ui.tsx ｜ 通用 UI 组件库：Card / Table / Tabs / Modal / Field / Status / StatCard / Pagination / useFetch / useList —— **全站视觉与交互的唯一出处**
 * ============================================================================
 * 【职责】通用 UI 组件库：Card / Table / Tabs / Modal / Field / Status / StatCard / Pagination / useFetch / useList —— **全站视觉与交互的唯一出处**
 *
 * 【说明】职责取自人工补充或本文件原有注释（不是新编的）。
 *
 * 【通用硬规矩】判据只有一处；接口只走 `src/api/client.ts`；改完跑 `npm run build` 与 `node scripts/regress-all.mjs`。
 * ============================================================================
 */

import { ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import api, { ApiError } from '../api/client'

// ============ 格式化 ============
export const fmtMoney = (v: any, digits = 2) => {
  const n = Number(v || 0)
  return n.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}
export const fmtInt = (v: any) => Number(v || 0).toLocaleString('zh-CN', { maximumFractionDigits: 0 })
export const fmtNum = (v: any, d = 2) => Number(v || 0).toLocaleString('zh-CN', { maximumFractionDigits: d })
export const fmtPct = (v: any, d = 1) => `${Number(v || 0).toFixed(d)}%`
export const today = () => new Date().toISOString().slice(0, 10)
export const dayAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)

// ============ 状态徽标 ============
const STATUS_MAP: Record<string, { text: string; cls: string }> = {
  draft: { text: '草稿', cls: 'bg-slate-100 text-slate-600' },
  submitted: { text: '待审批', cls: 'bg-amber-100 text-amber-700' },
  approving: { text: '审批中', cls: 'bg-indigo-100 text-indigo-700' },
  // 采购域（模块 07）新增状态：请购 / 发票 / 结算 / 付款
  converted: { text: '已转单', cls: 'bg-cyan-100 text-cyan-700' },
  verified: { text: '已认证', cls: 'bg-teal-100 text-teal-700' },
  posted: { text: '已入账', cls: 'bg-blue-100 text-blue-700' },
  audited: { text: '已审核', cls: 'bg-blue-100 text-blue-700' },
  settled: { text: '已结清', cls: 'bg-green-100 text-green-700' },
  open: { text: '未结清', cls: 'bg-amber-100 text-amber-700' },
  rejected: { text: '已驳回', cls: 'bg-red-100 text-red-600' },
  allocated: { text: '已分仓', cls: 'bg-cyan-100 text-cyan-700' },
  voided: { text: '已作废', cls: 'bg-slate-100 text-slate-400' },
  partial: { text: '部分收货', cls: 'bg-amber-100 text-amber-700' },
  approved: { text: '已审批', cls: 'bg-blue-100 text-blue-700' },
  received: { text: '已收货', cls: 'bg-teal-100 text-teal-700' },
  // 到货单与质检单拆分（模块 07）后新增：质检单（INS）与到货单（GR）都会用到
  inspected: { text: '已质检', cls: 'bg-teal-100 text-teal-700' },
  closed: { text: '已关闭', cls: 'bg-slate-100 text-slate-500' },
  cancelled: { text: '已取消', cls: 'bg-slate-100 text-slate-400' },
  confirmed: { text: '已确认', cls: 'bg-blue-100 text-blue-700' },
  picking: { text: '部分发货', cls: 'bg-indigo-100 text-indigo-700' },
  shipped: { text: '已发货', cls: 'bg-teal-100 text-teal-700' },
  completed: { text: '已完成', cls: 'bg-green-100 text-green-700' },
  returned: { text: '已退货', cls: 'bg-orange-100 text-orange-700' },
  pending: { text: '待发货', cls: 'bg-amber-100 text-amber-700' },
  refunding: { text: '退款中', cls: 'bg-orange-100 text-orange-700' },
  refunded: { text: '已退款', cls: 'bg-red-100 text-red-600' },
  checking: { text: '盘点中', cls: 'bg-blue-100 text-blue-700' },
  adjusted: { text: '已调整', cls: 'bg-green-100 text-green-700' },
  paid: { text: '已发放', cls: 'bg-green-100 text-green-700' },
  sent: { text: '已发送', cls: 'bg-teal-100 text-teal-700' },
  success: { text: '成功', cls: 'bg-green-100 text-green-700' },
  fail: { text: '失败', cls: 'bg-red-100 text-red-600' },
  active: { text: '启用', cls: 'bg-green-100 text-green-700' },
  inactive: { text: '停用', cls: 'bg-slate-100 text-slate-500' },
  expired: { text: '已过期', cls: 'bg-red-100 text-red-600' },
  danger: { text: '临期', cls: 'bg-orange-100 text-orange-700' },
  warning: { text: '关注', cls: 'bg-amber-100 text-amber-700' },
  notice: { text: '提示', cls: 'bg-slate-100 text-slate-600' }
}

export function Status({ value, text }: { value: string; text?: string }) {
  const m = STATUS_MAP[value] || { text: value, cls: 'bg-slate-100 text-slate-600' }
  return <span className={`tag ${m.cls}`}>{text || m.text}</span>
}

// ============ 基础组件 ============
export function Card({ children, className = '', pad = true }: { children: ReactNode; className?: string; pad?: boolean }) {
  return <div className={`card ${pad ? 'card-pad' : ''} ${className}`}>{children}</div>
}

export function SectionTitle({ title, desc, right }: { title: string; desc?: string; right?: ReactNode }) {
  return (
    <div className="suite-section-heading flex items-start justify-between mb-4 gap-3 flex-wrap">
      <div>
        <h2 className="suite-section-title text-base font-semibold text-slate-800">{title}</h2>
        {desc && <p className="suite-section-description text-[13px] text-slate-500 mt-1 leading-relaxed">{desc}</p>}
      </div>
      {right && <div className="suite-section-actions flex items-center gap-2 flex-wrap">{right}</div>}
    </div>
  )
}

export function StatCard({
  label,
  value,
  sub,
  tone = 'default',
  icon
}: {
  label: string
  value: ReactNode
  sub?: ReactNode
  tone?: 'default' | 'brand' | 'green' | 'red' | 'amber' | 'bad' | 'warn' | 'good'
  icon?: ReactNode
}) {
  const tones: Record<string, string> = {
    default: 'text-slate-800',
    brand: 'text-brand-700',
    green: 'text-green-600',
    red: 'text-red-600',
    amber: 'text-amber-600',
    bad: 'text-red-600',
    warn: 'text-amber-600',
    good: 'text-green-600'
  }
  return (
    <div className="kpi">
      <div className="flex items-center justify-between">
        <span className="kpi-label">{label}</span>
        {icon && <span className="text-slate-300">{icon}</span>}
      </div>
      <div className={`kpi-value ${tones[tone]}`}>{value}</div>
      {sub && <div className="kpi-sub">{sub}</div>}
    </div>
  )
}

export function Table({
  columns,
  data,
  loading,
  empty = '暂无数据',
  rowKey = (r: any, i: number) => r.id ?? i,
  onRowClick
}: {
  columns: { key: string; title: ReactNode; width?: number | string; align?: 'left' | 'right' | 'center'; render?: (row: any, index: number) => ReactNode }[]
  data: any[]
  loading?: boolean
  empty?: string
  rowKey?: (row: any, i: number) => any
  onRowClick?: (row: any) => void
}) {
  return (
    <div className="suite-table-wrap table-wrap" role="region" aria-label="业务数据表格" tabIndex={0}>
      <table className="tbl" aria-busy={!!loading}>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col" style={{ width: c.width, minWidth: c.width }} className={c.align === 'right' ? 'text-right' : c.align === 'center' ? 'text-center' : ''}>
                {c.title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {loading ? (
            <tr>
              <td colSpan={Math.max(columns.length, 1)} className="text-center py-10 text-slate-500">
                <div role="status" className="suite-table-loading">正在加载数据…</div>
              </td>
            </tr>
          ) : data.length === 0 ? (
            <tr>
              <td colSpan={Math.max(columns.length, 1)} className="text-center py-10 text-slate-500">
                <div role="status" className="suite-table-empty">{empty}</div>
              </td>
            </tr>
          ) : (
            data.map((row, i) => (
              <tr
                key={rowKey(row, i)}
                className={onRowClick ? 'cursor-pointer' : ''}
                tabIndex={onRowClick ? 0 : undefined}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
                onKeyDown={onRowClick ? (event) => {
                  if (event.target !== event.currentTarget || !['Enter', ' '].includes(event.key)) return
                  event.preventDefault()
                  onRowClick(row)
                } : undefined}
              >
                {columns.map((c) => (
                  <td key={c.key} className={c.align === 'right' ? 'text-right tabular-nums' : c.align === 'center' ? 'text-center' : ''}>
                    {c.render ? c.render(row, i) : (row[c.key] ?? '-')}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  )
}

export function Pagination({ page, pageSize, total, onChange }: { page: number; pageSize: number; total: number; onChange: (p: number) => void }) {
  const pages = Math.max(Math.ceil(Math.max(total, 0) / Math.max(pageSize, 1)), 1)
  const currentPage = Math.min(pages, Math.max(1, Math.trunc(page) || 1))
  // Include first/last pages and a small local window, with at most five numbered buttons.
  const numberedPages = pages <= 5
    ? Array.from({ length: pages }, (_, index) => index + 1)
    : currentPage <= 3
      ? [1, 2, 3, 4, pages]
      : currentPage >= pages - 2
        ? [1, pages - 3, pages - 2, pages - 1, pages]
        : [1, currentPage - 1, currentPage, currentPage + 1, pages]
  const items: (number | string)[] = []
  for (const number of numberedPages) {
    const previous = items[items.length - 1]
    if (typeof previous === 'number' && number - previous > 1) items.push(`gap-${previous}`)
    items.push(number)
  }
  const goTo = (target: number) => onChange(Math.min(pages, Math.max(1, target)))
  return (
    <div className="suite-pagination flex items-center justify-between px-1 pt-3 gap-3 flex-wrap text-[13px] text-slate-500">
      <span role="status" aria-live="polite">
        共 {fmtInt(total)} 条 · 每页 {pageSize} 条 · 第 {currentPage}/{pages} 页
      </span>
      <nav className="flex gap-1 flex-wrap items-center max-w-full" aria-label="列表分页">
        <button type="button" className="btn-ghost btn-sm" disabled={currentPage <= 1 || total === 0} onClick={() => goTo(currentPage - 1)}>
          上一页
        </button>
        {items.map((item) => typeof item === 'number' ? (
          <button
            key={item}
            type="button"
            aria-label={`第 ${item} 页`}
            aria-current={item === currentPage ? 'page' : undefined}
            className={`${item === currentPage ? 'btn-primary' : 'btn-ghost'} btn-sm min-w-8 px-2`}
            disabled={total === 0}
            onClick={() => goTo(item)}
          >
            {item}
          </button>
        ) : <span key={item} className="px-1" aria-hidden="true">…</span>)}
        <button type="button" className="btn-ghost btn-sm" disabled={currentPage >= pages || total === 0} onClick={() => goTo(currentPage + 1)}>
          下一页
        </button>
      </nav>
    </div>
  )
}

let modalSequence = 0
const modalStack: HTMLElement[] = []
let overflowBeforeModal = ''

export function Modal({
  open,
  title,
  onClose,
  children,
  footer,
  width = 720
}: {
  open: boolean
  title: ReactNode
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  width?: number
}) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const [titleId] = useState(() => `suite-modal-title-${++modalSequence}`)

  useEffect(() => {
    if (!open || !dialogRef.current) return
    const dialog = dialogRef.current
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (modalStack.length === 0) {
      overflowBeforeModal = document.body.style.overflow
      document.body.style.overflow = 'hidden'
    }
    modalStack.push(dialog)
    const isTopModal = () => modalStack[modalStack.length - 1] === dialog
    const focusable = () => Array.from(dialog.querySelectorAll<HTMLElement>(
      'button:not([disabled]), a[href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )).filter((element) => !element.hidden && element.getAttribute('aria-hidden') !== 'true' && element.getClientRects().length > 0)
    const firstField = dialog.querySelector<HTMLElement>('input:not([disabled]):not([readonly]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled])')
    ;(firstField || focusable()[0] || dialog).focus()

    const onKeyDown = (event: KeyboardEvent) => {
      if (!isTopModal()) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closeRef.current()
        return
      }
      if (event.key !== 'Tab') return
      const controls = focusable()
      const first = controls[0]
      const last = controls[controls.length - 1]
      if (!first) {
        event.preventDefault()
        dialog.focus()
      } else if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
        event.preventDefault()
        first.focus()
      }
    }
    const onFocusIn = (event: FocusEvent) => {
      if (isTopModal() && event.target instanceof Node && !dialog.contains(event.target)) {
        ;(focusable()[0] || dialog).focus()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('focusin', onFocusIn)
    return () => {
      const wasTopModal = isTopModal()
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('focusin', onFocusIn)
      const index = modalStack.indexOf(dialog)
      if (index !== -1) modalStack.splice(index, 1)
      if (modalStack.length === 0) document.body.style.overflow = overflowBeforeModal
      if (wasTopModal && previousFocus && document.contains(previousFocus)) previousFocus.focus()
    }
  }, [open])

  if (!open) return null
  return (
    <div className="suite-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-3 sm:p-6" onClick={(event) => { if (event.target === event.currentTarget) closeRef.current() }}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="suite-modal-dialog bg-white rounded-lg shadow-xl w-full flex flex-col outline-none"
        style={{ maxWidth: width, maxHeight: 'calc(100dvh - 32px)' }}
      >
        <div className="suite-modal-header flex items-center justify-between gap-3 px-4 py-3 border-b border-slate-200 shrink-0">
          <h3 id={titleId} className="suite-modal-title text-base font-semibold text-slate-800">{title}</h3>
          <button type="button" aria-label="关闭弹窗" className="suite-modal-close text-slate-500 hover:text-slate-800 text-xl leading-none" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="suite-modal-body p-4 overflow-y-auto min-h-0">{children}</div>
        {footer && <div className="suite-modal-footer px-4 py-3 border-t border-slate-200 flex justify-end gap-2 flex-wrap shrink-0">{footer}</div>}
      </div>
    </div>
  )
}

export function Field({
  label,
  children,
  hint,
  error,
  errorId,
  required,
  span
}: {
  label: string
  children: ReactNode
  hint?: string
  error?: string
  errorId?: string
  required?: boolean
  span?: 1 | 2 | 3
}) {
  return (
    <label className={`suite-field form-row ${span === 2 ? 'col-span-2' : span === 3 ? 'col-span-3' : ''}`}>
      <span className="label">
        {label} {required && <span className="text-red-500">*</span>}
      </span>
      {children}
      {hint && <span className="suite-field-hint text-[12px] text-slate-500 mt-1 leading-relaxed">{hint}</span>}
      {error && <span id={errorId} className="suite-field-error text-[12px] text-red-600 mt-1" role="alert">{error}</span>}
    </label>
  )
}

export function Tabs({ tabs, value, onChange }: { tabs: { key: string; label: string; count?: number }[]; value: string; onChange: (k: string) => void }) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  const selectedIndex = Math.max(0, tabs.findIndex((tab) => tab.key === value))
  return (
    <div role="tablist" aria-label="内容选项" className="suite-tabs flex border-b border-slate-200 mb-3 overflow-x-auto">
      {tabs.map((t, index) => (
        <button
          key={t.key}
          ref={(element) => { buttons.current[index] = element }}
          type="button"
          role="tab"
          aria-selected={value === t.key}
          tabIndex={index === selectedIndex ? 0 : -1}
          className={`tab ${value === t.key ? 'tab-active' : ''}`}
          onClick={() => onChange(t.key)}
          onKeyDown={(event) => {
            let next = index
            if (event.key === 'ArrowRight') next = (index + 1) % tabs.length
            else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length
            else if (event.key === 'Home') next = 0
            else if (event.key === 'End') next = tabs.length - 1
            else return
            event.preventDefault()
            onChange(tabs[next].key)
            buttons.current[next]?.focus()
          }}
        >
          {t.label}
          {t.count !== undefined && <span className="ml-1.5 text-slate-400">{t.count}</span>}
        </button>
      ))}
    </div>
  )
}

export function Empty({ text = '暂无数据', action }: { text?: string; action?: ReactNode }) {
  return (
    <div role="status" className="flex flex-col items-center justify-center py-14 text-slate-500 gap-3">
      <div className="w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center text-slate-300 text-xl">∅</div>
      <span className="text-[13px]">{text}</span>
      {action}
    </div>
  )
}

// ============ 消息提示 ============
let toastFn: ((msg: string, type?: 'success' | 'error' | 'info') => void) | null = null
export function toast(msg: string, type: 'success' | 'error' | 'info' = 'success') {
  toastFn?.(msg, type)
}

export function ToastHost() {
  const [list, setList] = useState<{ id: number; msg: string; type: string }[]>([])
  const timers = useRef<Set<number>>(new Set())
  useEffect(() => {
    toastFn = (msg, type = 'success') => {
      const id = Date.now() + Math.random()
      setList((l) => [...l, { id, msg, type }])
      const timer = window.setTimeout(() => {
        setList((l) => l.filter((x) => x.id !== id))
        timers.current.delete(timer)
      }, type === 'error' ? 6000 : 4000)
      timers.current.add(timer)
    }
    return () => {
      toastFn = null
      timers.current.forEach((timer) => window.clearTimeout(timer))
      timers.current.clear()
    }
  }, [])
  const cls: Record<string, string> = {
    success: 'bg-slate-900 text-white',
    error: 'bg-red-600 text-white',
    info: 'bg-brand-700 text-white'
  }
  return (
    <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[100] flex flex-col gap-2 items-center pointer-events-none">
      {list.map((t) => (
        <div key={t.id} role={t.type === 'error' ? 'alert' : 'status'} aria-atomic="true" className={`suite-toast px-4 py-2 rounded-md text-[13px] shadow-lg ${cls[t.type] || cls.success}`}>
          {t.msg}
        </div>
      ))}
    </div>
  )
}

// ============ 数据请求 hook ============
export function useFetch<T = any>(path: string | null, params?: Record<string, any>, deps: any[] = []) {
  const [data, setData] = useState<T | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [errorStatus, setErrorStatus] = useState<number | null>(null)
  const [errorCode, setErrorCode] = useState<string | null>(null)
  // AC11：服务端缓存接口顶层的 cached_at / cache_ttl_ms（看板“数据截至”戳）；其它接口为 null
  const [stamp, setStamp] = useState<{ cachedAt: string; ttlMs: number } | null>(null)

  // 同一列表连续发请求时（保存后刷新、紧接着点查询），先发的慢请求可能后到并覆盖新结果；只认最后一次发出的请求
  const latest = useRef(0)

  const reload = useCallback(async () => {
    if (!path) return
    const seq = ++latest.current
    setLoading(true)
    setError(null)
    try {
      const res = await api.get(path, params)
      if (seq !== latest.current) return
      setData(res.data)
      setStamp(typeof res.cached_at === 'string' ? { cachedAt: res.cached_at, ttlMs: Number(res.cache_ttl_ms) || 0 } : null)
      // 只有成功响应才解除 403/功能关闭的阻断态，重试期间不提前回到"空数据"页面
      setErrorStatus(null); setErrorCode(null)
    } catch (e: any) {
      if (seq !== latest.current) return
      setError(e.message)
      const status = e instanceof ApiError ? e.status : null
      const code = e instanceof ApiError ? e.code || null : null
      setErrorStatus(status); setErrorCode(code)
      // 403/401/功能关闭时清掉旧数据，避免把拒绝画成上一次的成功结果
      if (status === 401 || status === 403 || code === 'FEATURE_DISABLED') { setData(null); setStamp(null) }
    } finally {
      if (seq === latest.current) setLoading(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, JSON.stringify(params || {})])

  useEffect(() => {
    reload()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reload, ...deps])

  return { data, loading, error, errorStatus, errorCode, reload, setData, stamp }
}

export function useList<T = any>(path: string, initParams: Record<string, any> = {}) {
  const [page, setPage] = useState(1)
  const [pageSize] = useState(initParams.pageSize || 20)
  const [filters, setFilters] = useState<Record<string, any>>({})
  const params = { ...initParams, ...filters, page, pageSize }
  const { data, loading, error, errorStatus, errorCode, reload } = useFetch<any>(path, params, [page, JSON.stringify(filters)])
  return {
    list: (data?.list || []) as T[],
    total: data?.total || 0,
    summary: data?.summary,
    loading,
    error,
    errorStatus,
    errorCode,
    page,
    pageSize,
    filters,
    setFilters: (f: Record<string, any>) => {
      setFilters(f)
      setPage(1)
    },
    setPage,
    reload
  }
}

// ============ 简易柱状/折线（SVG，避免引入重型图表依赖时的兜底） ============
export function MiniBars({ data, height = 120, color = '#2568a6' }: { data: { label: string; value: number }[]; height?: number; color?: string }) {
  const max = Math.max(...data.map((d) => d.value), 1)
  return (
    <div className="flex items-end gap-1" style={{ height }}>
      {data.map((d, i) => (
        <div key={i} className="flex-1 flex flex-col items-center justify-end group" title={`${d.label}: ${fmtNum(d.value)}`}>
          <div
            className="w-full rounded-t transition-all"
            style={{ height: `${Math.max((d.value / max) * (height - 18), 2)}px`, background: color, opacity: 0.85 }}
          />
          <span className="text-[10px] text-slate-400 mt-1 truncate w-full text-center">{d.label}</span>
        </div>
      ))}
    </div>
  )
}
