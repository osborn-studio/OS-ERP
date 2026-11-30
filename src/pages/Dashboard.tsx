/**
 * ============================================================================
 * 文件标识：src/pages/Dashboard.tsx ｜ 经营看板
 * ============================================================================
 * 【职责】经营看板（页面）
 * 【入口】/
 * 【主要接口】/dashboard/summary、/dashboard/trend、/dashboard/channel、/dashboard/top、/dashboard/todos、/dashboard/recent
 *
 * 【说明】本块由 `scripts/check-file-header.mjs` 的批量补标识生成：职责**取自本页自己的标题**、
 *   入口取自 `src/App.tsx` 的路由表、接口取自本页实际调用的接口（**都不是新编的**）。
 *   人工完善时补：这页回答用户的什么问题 / 为什么这样组织 / 改它要注意什么。
 *
 * 【通用硬规矩】判据只有一处；下拉选项从 `/api/meta/*` 取，不要在页面里写死；
 *   改完跑 `npm run build` 与 `node scripts/regress-all.mjs`。
 * ============================================================================
 */
/**
 * 页面：经营看板
 */

import { Link } from 'react-router-dom'
import { ChevronRight, RefreshCw } from 'lucide-react'
import {
  ResponsiveContainer, AreaChart, Area, XAxis, YAxis, Tooltip, CartesianGrid,
  PieChart, Pie, Cell, BarChart, Bar
} from 'recharts'
import { useFetch, Card, StatCard, SectionTitle, Status, fmtMoney, fmtInt, fmtPct } from '../components/ui'
import { useAuth } from '../store/auth'
import { useRuntimeCapabilities } from '../store/runtime-capabilities'
import { hasDealer } from '../constants/capabilities'
import { selectCacheStamp } from '../utils/cache-stamp'
import { workspaceNavigationForRole } from '../components/Layout'

const PIE_COLORS = ['#2568a6', '#1d9e75', '#7f77dd', '#d85a30', '#ba7517', '#d4537e', '#5f5e5a']

export default function Dashboard() {
  // 经销商只有美妆 / 服装有；连锁餐饮看这一块等于看一个永远为空的榜单
  const { industry, user } = useAuth()
  const { enabled } = useRuntimeCapabilities()
  const showDealer = hasDealer(industry)
  const shortcutPaths = ['/purchase/workbench', '/sales/orders', '/inventory/stocks', '/finance/receivables', '/master/products', '/system/approval']
  const shortcuts = workspaceNavigationForRole(user?.role || 'viewer', industry, enabled)
    .filter((entry) => shortcutPaths.includes(entry.path)).sort((a, b) => shortcutPaths.indexOf(a.path) - shortcutPaths.indexOf(b.path))
  const { data: s, stamp: sStamp, reload: reloadSummary, loading: sLoading, error: sErr, errorStatus: sStatus } = useFetch<any>('/dashboard/summary')
  const { data: trend, stamp: trendStamp, reload: reloadTrend, loading: trendLoading, error: trendErr } = useFetch<any[]>('/dashboard/trend', { days: 30 })
  const { data: channel, reload: reloadChannel } = useFetch<any>('/dashboard/channel', { days: 90 })
  const { data: top, stamp: topStamp, reload: reloadTop, loading: topLoading, error: topErr } = useFetch<any>('/dashboard/top', { days: 30 })
  const { data: todos, stamp: todosStamp, reload: reloadTodos, loading: todosLoading, error: todosErr } = useFetch<any>('/dashboard/todos')
  const { data: recent, reload: reloadRecent } = useFetch<any>('/dashboard/recent')
  // AC11：四个缓存接口（summary / trend / top / todos）的“数据截至”戳——取最早的一个；有任何一个没戳就不显示（见 utils/cache-stamp.ts）
  const stampView = selectCacheStamp([sStamp, trendStamp, topStamp, todosStamp])
  const refreshing = sLoading || trendLoading || topLoading || todosLoading
  // 取数失败时页面保留上一次成功的数据与戳（戳仍然诚实：那就是这些数据的时间），但必须明说“刷新失败”，并且仍给重试入口；401/403 不画重试（无权限不是重试能解决的）
  const failed = !refreshing && !!(sErr || trendErr || topErr || todosErr)
  const denied = sStatus === 401 || sStatus === 403
  const refreshAll = () => { reloadSummary(); reloadTrend(); reloadChannel(); reloadTop(); reloadTodos(); reloadRecent() }

  const channelData = [
    ...(channel?.offline || []).map((x: any) => ({ name: x.name, value: Number(x.amount || 0) })),
    ...(channel?.online || []).map((x: any) => ({ name: x.platform_name, value: Number(x.amount || 0) }))
  ].filter((x) => x.value > 0)

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h1 className="suite-page-title">经营看板</h1>
        {(stampView || (failed && !denied)) && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-ink-600">
            {stampView && <span data-testid="dashboard-cache-stamp" data-cached-at={stampView.cachedAt} data-ttl-ms={stampView.ttlMs}>{stampView.text}</span>}
            <button type="button" className="btn-ghost btn-sm" data-testid="dashboard-refresh" disabled={refreshing} onClick={refreshAll}>
              <RefreshCw size={13} aria-hidden="true" className={refreshing ? 'animate-spin' : ''} /> {refreshing ? '刷新中…' : '刷新'}
            </button>
          </div>
        )}
      </div>
      {failed && !denied && (
        <p role="alert" data-testid="dashboard-refresh-failed" className="text-[13px] text-red-700">
          {stampView ? '刷新失败，仍显示上次数据。' : '部分数据加载失败，请刷新重试。'}
        </p>
      )}

      {/* KPI */}
      <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
        <StatCard
          label="本月销售额"
          value={`¥${fmtMoney(s?.month?.amount, 0)}`}
          sub={
            s?.growth === null || s?.growth === undefined
              ? '暂无上月对比'
              : `环比 ${s.growth >= 0 ? '↑' : '↓'} ${Math.abs(s.growth)}%`
          }
          tone="brand"
        />
        <StatCard label="本月订单" value={fmtInt(s?.month?.orders)} sub={`出货 ${fmtInt(s?.month?.qty)} 件`} />
        <StatCard
          label="线上 GMV（本月）"
          value={`¥${fmtMoney(s?.omsMonth?.gmv, 0)}`}
          sub={`${fmtInt(s?.omsMonth?.orders)} 笔 · 待发货 ${fmtInt(s?.omsMonth?.pending)}`}
          tone="green"
        />
        <StatCard
          label="库存金额"
          value={`¥${fmtMoney(s?.inventory?.amount, 0)}`}
          sub={`${fmtInt(s?.inventory?.qty)} 件 / ${fmtInt(s?.inventory?.skus)} 个 SKU`}
        />
        <StatCard
          label="待回款"
          value={`¥${fmtMoney(s?.receivable?.unpaid, 0)}`}
          sub={`采购应付 ¥${fmtMoney(s?.payable?.amount, 0)}`}
          tone="amber"
        />
        <StatCard
          label="本月采购"
          value={`¥${fmtMoney(s?.purchaseMonth?.amount, 0)}`}
          sub={`${fmtInt(s?.purchaseMonth?.orders)} 笔采购订单`}
        />
      </div>

      {shortcuts.length > 0 && (
        <Card>
          <SectionTitle title="常用功能" />
          <nav className="grid grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6 gap-2" aria-label="常用功能">
            {shortcuts.map((entry) => (
              <Link key={entry.path} to={entry.path} className="flex min-h-9 items-center justify-between gap-2 rounded-md border border-ink-200 px-3 py-1.5 text-[13px] text-ink-900 hover:border-brand-300 hover:bg-brand-50">
                {entry.title}
                <ChevronRight size={14} aria-hidden="true" className="shrink-0 text-ink-600" />
              </Link>
            ))}
          </nav>
        </Card>
      )}

      <Card>
        <SectionTitle title="待办事项" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <TodoBlock
            title="待发货订单"
            count={s?.alerts?.pending_delivery || 0}
            to="/sales/orders?status=confirmed"
            items={(todos?.pendingDelivery || []).slice(0, 4).map((x: any) => ({
              main: x.doc_no,
              sub: `${x.customer_name || '-'} · ¥${fmtMoney(x.receivable_amount, 0)}`
            }))}
            tone="amber"
          />
          <TodoBlock
            title="待收货采购"
            count={s?.alerts?.pending_receipt || 0}
            to="/purchase/orders"
            items={(todos?.pendingReceipt || []).slice(0, 4).map((x: any) => ({
              main: x.doc_no,
              sub: `${x.supplier_name} · ¥${fmtMoney(x.total_amount, 0)}`
            }))}
            tone="brand"
          />
          <TodoBlock
            title="线上待发货"
            count={s?.alerts?.oms_pending || 0}
            to="/oms/orders?status=pending"
            items={(todos?.omsPending || []).slice(0, 4).map((x: any) => ({
              main: x.platform_order_no,
              sub: `${x.platform_name} · ${x.sales_order_id ? '已转单' : '未转单'}`
            }))}
            tone="green"
          />
          <TodoBlock
            title="库存与效期预警"
            count={(s?.alerts?.below_safe || 0) + (s?.alerts?.expiring || 0)}
            to="/inventory/alerts"
            items={[
              { main: `低于安全库存 ${s?.alerts?.below_safe || 0} 个 SKU` },
              { main: `90 天内临期 ${s?.alerts?.expiring || 0} 个批次` },
              { main: `信用额度预警 ${s?.alerts?.credit_alert || 0} ${showDealer ? '家经销商' : '家客户'}`, sub: '占用率超过 80%' }
            ]}
            tone="red"
          />
        </div>
      </Card>

      {/* 趋势 + 渠道 */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <Card className="xl:col-span-2">
          <SectionTitle title="近 30 天销售趋势" desc="线下（经销商+门店）与线上（平台+自营）合并口径" />
          <div style={{ height: 280 }}>
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={trend || []} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id="gOffline" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#2568a6" stopOpacity={0.28} />
                    <stop offset="100%" stopColor="#2568a6" stopOpacity={0.02} />
                  </linearGradient>
                  <linearGradient id="gOnline" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#1d9e75" stopOpacity={0.28} />
                    <stop offset="100%" stopColor="#1d9e75" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#eef2f6" vertical={false} />
                <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#94a3b8' }} tickFormatter={(v) => String(v).slice(5)} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} tickFormatter={(v) => (v >= 10000 ? `${(v / 10000).toFixed(0)}万` : v)} />
                <Tooltip
                  formatter={(v: any, n: any) => [`¥${fmtMoney(v, 0)}`, n === 'offline' ? '线下销售' : n === 'online' ? '线上销售' : '采购']}
                  labelStyle={{ fontSize: 12 }}
                  contentStyle={{ fontSize: 12, borderRadius: 8, border: '1px solid #e2e8f0' }}
                />
                <Area type="monotone" dataKey="offline" stroke="#2568a6" strokeWidth={2} fill="url(#gOffline)" />
                <Area type="monotone" dataKey="online" stroke="#1d9e75" strokeWidth={2} fill="url(#gOnline)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
          <div className="flex gap-4 mt-1 text-[12px] text-slate-500">
            <span className="flex items-center gap-1.5"><i className="w-2.5 h-2.5 rounded-sm bg-brand-600 inline-block" />线下销售</span>
            <span className="flex items-center gap-1.5"><i className="w-2.5 h-2.5 rounded-sm bg-[#1d9e75] inline-block" />线上销售</span>
          </div>
        </Card>

        <Card>
          <SectionTitle title="近 90 天渠道结构" />
          {channelData.length === 0 ? (
            <div className="text-center text-slate-400 text-[13px] py-16">暂无数据</div>
          ) : (
            <>
              <div style={{ height: 200 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={channelData} dataKey="value" nameKey="name" innerRadius={52} outerRadius={78} paddingAngle={2}>
                      {channelData.map((_, i) => (
                        <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} />
                      ))}
                    </Pie>
                    <Tooltip formatter={(v: any) => `¥${fmtMoney(v, 0)}`} contentStyle={{ fontSize: 12, borderRadius: 8 }} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="flex flex-col gap-1.5 mt-2">
                {channelData.map((c, i) => {
                  const total = channelData.reduce((a, b) => a + b.value, 0)
                  return (
                    <div key={c.name} className="flex items-center gap-2 text-[12px]">
                      <i className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ background: PIE_COLORS[i % PIE_COLORS.length] }} />
                      <span className="flex-1 text-slate-600 truncate">{c.name}</span>
                      <span className="text-slate-400 tabular-nums">{fmtPct((c.value / total) * 100, 1)}</span>
                      <span className="text-slate-700 tabular-nums w-20 text-right">¥{fmtMoney(c.value, 0)}</span>
                    </div>
                  )
                })}
              </div>
            </>
          )}
        </Card>
      </div>

      {/* 排行 + 最近单据 */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <Card>
          <SectionTitle title="近 30 天商品销售排行" />
          <div style={{ height: 240 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={(top?.products || []).slice(0, 8)} layout="vertical" margin={{ left: 8, right: 16 }}>
                <XAxis type="number" hide />
                <YAxis
                  type="category"
                  dataKey="product_name"
                  width={110}
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(v: string) => (v.length > 8 ? v.slice(0, 8) + '…' : v)}
                />
                <Tooltip formatter={(v: any) => `¥${fmtMoney(v, 0)}`} contentStyle={{ fontSize: 12, borderRadius: 8 }} />
                <Bar dataKey="amount" fill="#2568a6" radius={[0, 4, 4, 0]} barSize={14} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>

        {showDealer && (
        <Card>
          <SectionTitle title="近 30 天经销商销售排行" right={<Link className="text-[12px] link" to="/dealers">全部 →</Link>} />
          <div className="flex flex-col divide-y divide-slate-100">
            {(top?.dealers || []).slice(0, 6).map((d: any, i: number) => (
              <div key={i} className="flex items-center gap-3 py-2">
                <span className={`w-5 h-5 rounded text-[11px] flex items-center justify-center ${i < 3 ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-500'}`}>
                  {i + 1}
                </span>
                <div className="flex-1 min-w-0">
                  <div className="text-[13px] text-slate-700 truncate">{d.name}</div>
                  <div className="text-[11px] text-slate-400">{d.orders} 笔订单</div>
                </div>
                <span className="text-[13px] text-slate-800 tabular-nums">¥{fmtMoney(d.amount, 0)}</span>
              </div>
            ))}
            {(top?.dealers || []).length === 0 && <div className="text-center text-slate-400 text-[13px] py-10">暂无数据</div>}
          </div>
        </Card>
        )}

        <Card>
          <SectionTitle title="最近单据" />
          <div className="flex flex-col divide-y divide-slate-100">
            {(recent?.salesOrders || []).slice(0, 5).map((o: any) => (
              <div key={o.doc_no} className="flex items-center gap-2 py-2">
                <span className="tag bg-brand-50 text-brand-700">销售</span>
                <div className="flex-1 min-w-0">
                  <div className="text-[12px] text-slate-700 truncate">{o.doc_no}</div>
                  <div className="text-[11px] text-slate-400 truncate">{o.customer_name}</div>
                </div>
                <div className="text-right">
                  <div className="text-[12px] text-slate-700 tabular-nums">¥{fmtMoney(o.receivable_amount, 0)}</div>
                  <Status value={o.status} />
                </div>
              </div>
            ))}
            {(recent?.omsOrders || []).slice(0, 4).map((o: any) => (
              <div key={o.platform_order_no} className="flex items-center gap-2 py-2">
                <span className="tag bg-teal-50 text-teal-700">线上</span>
                <div className="flex-1 min-w-0">
                  <div className="text-[12px] text-slate-700 truncate">{o.platform_order_no}</div>
                  <div className="text-[11px] text-slate-400 truncate">
                    {o.platform_name} · {o.buyer_nick}
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-[12px] text-slate-700 tabular-nums">¥{fmtMoney(o.pay_amount, 0)}</div>
                  <Status value={o.status} />
                </div>
              </div>
            ))}
          </div>
        </Card>
      </div>

    </div>
  )
}

function TodoBlock({
  title,
  count,
  items,
  to,
  tone
}: {
  title: string
  count: number
  items: { main: string; sub?: string }[]
  to: string
  tone: 'amber' | 'brand' | 'green' | 'red'
}) {
  const tones = {
    amber: 'text-amber-600 bg-amber-50',
    brand: 'text-brand-700 bg-brand-50',
    green: 'text-green-600 bg-green-50',
    red: 'text-red-600 bg-red-50'
  }
  return (
    <div className="border border-slate-200 rounded-lg">
      <Link to={to} className="flex min-h-9 items-center gap-2 rounded-t-lg px-3 py-2 bg-slate-50/70 hover:bg-brand-50" aria-label={`${title}，${count} 项，查看列表`}>
        <span className="flex-1 text-[13px] text-slate-700">{title}</span>
        <span className={`tag ${tones[tone]}`}>{count}</span>
        <ChevronRight size={14} aria-hidden="true" className="shrink-0 text-ink-600" />
      </Link>
      <div className="divide-y divide-slate-100">
        {items.length === 0 && <div className="px-3 py-4 text-[12px] text-slate-400">暂无待处理事项</div>}
        {items.map((it, i) => (
          <div key={i} className="px-3 py-2">
            <div className="text-[12px] text-slate-700 truncate">{it.main}</div>
            {it.sub && <div className="text-[11px] text-ink-600 truncate">{it.sub}</div>}
          </div>
        ))}
      </div>
    </div>
  )
}
