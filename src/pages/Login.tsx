/**
 * ============================================================================
 * 文件标识：src/pages/Login.tsx ｜ 全站**唯一**登录页（行业版本 + 角色 + 账号密码）
 * ============================================================================
 * 【这一页回答什么】
 *   「我该用哪个账号进去？这个账号能看到什么？」
 *
 * 【为什么全站只有一个登录页】
 *   历史上有两个入口：`public/enter.html`（选行业后**自动用 admin 登录**）与 `/login`。
 *   后果是：演示时无论谁点入口页，都以 `admin` 进去 —— 客户根本看不到"不同角色菜单不同"，
 *   而且两套登录逻辑各写一遍，改密码规则要改两处。
 *   ⇒ 现在 `enter.html` **只做跳转**（保留旧链接可用），真正登录只在这里发生。
 *
 * 【三个区块的顺序是有意的】
 *   ① 行业版本（决定连哪个库）→ ② 角色（决定菜单与权限）→ ③ 账号密码（可手填，也可由②带入）。
 *   顺序反了就会让人先想账号，而演示现场真正想表达的是"这个版本、这个角色"。
 *
 * 【演示角色卡片的口径】
 *   卡片上的「能看到什么」与 `src/components/Layout.tsx` 的角色族、以及后端 `role_permissions`
 *   是同一件事的三种呈现。**这里不写死权限清单**，只写一句人话范围；
 *   真实菜单以登录后侧栏为准（登录页写细了必然与代码分叉）。
 *
 * 【改它要注意】
 *   · 新增角色：这里加一张卡 + `server/db/seed.js` 建账号 + `Layout.tsx` 的角色族加一行；
 *   · 餐饮版没有经销商 ⇒ 卡片按 `industries` 过滤（不是权限，是业务形态）；
 *   · 密码只能写在演示卡片上（演示环境），正式环境必须删掉这一块。
 * ============================================================================
 */

import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../store/auth'
import { useRuntimeCapabilities } from '../store/runtime-capabilities'
import { CapabilityStatus } from '../components/CapabilityGate'
import api from '../api/client'
import { Field, toast } from '../components/ui'
import { PRODUCT_NAME, PRODUCT_SUBTITLE, PRODUCT_GLYPH } from '../constants/brand'
import { Sparkles, PlayCircle, BookOpen, Monitor } from 'lucide-react'

/**
 * 演示角色。
 * `industries` 不填 = 所有行业都有；填了就是白名单（经销商只有美妆/服装有）。
 */
const DEMO_ROLES: {
  u: string
  p: string
  label: string
  scope: string
  industries?: string[]
}[] = [
  { u: 'admin', p: '12345', label: '系统管理员', scope: '全部菜单 · 系统设置 · AI 与 MCP 控制台' },
  { u: 'boss', p: '123456', label: '老板 / 总经理', scope: '全部数据只读 + 关键审批（无系统设置）' },
  { u: 'scm', p: '123456', label: '供应链主管', scope: '采购 / 存货 / 生产 / 质检；销售财务只读' },
  { u: 'purchase', p: '123456', label: '采购主管', scope: '采购 / 收货 / 供应商 / 存货查询' },
  { u: 'sales', p: '123456', label: '销售主管', scope: '销售 / 经销商 / 订货中心 / 线上 OMS' },
  { u: 'warehouse', p: '123456', label: '仓储主管', scope: '存货 / 调拨 / 盘点 / 收货 / 质检' },
  { u: 'finance', p: '123456', label: '财务', scope: '应收核销 / 凭证 / 报表 / 应付' },
  { u: 'store01', p: '123456', label: '门店店长', scope: '仅本门店：POS 收银 / 库存 / 要货', industries: ['cosmetic', 'apparel', 'food'] },
  { u: 'dealer01', p: '123456', label: '经销商', scope: '仅本单位：订货中心 + 对账单', industries: ['cosmetic', 'apparel'] },
  { u: 'viewer', p: '123456', label: '只读访客', scope: '看板 + 只读查询，不能改任何数据' }
]

// 行业版本视觉提示
const INDUSTRY_META: Record<string, { emoji: string; tag: string; sample: string }> = {
  cosmetic: { emoji: '💄', tag: '美妆个护', sample: '精华面霜 · 彩妆香氛 · 洗护防晒' },
  food: { emoji: '🍜', tag: '连锁餐饮', sample: '门店现制 · 中央厨房 · 食材效期' },
  apparel: { emoji: '👗', tag: '服饰鞋包', sample: '颜色尺码 · 季节面料 · 搭配组合装' }
}

export default function Login() {
  const { login, loading, sessionNotice, dismissSessionNotice } = useAuth()
  const { isDemo, enabled } = useRuntimeCapabilities()
  const nav = useNavigate()
  const [form, setForm] = useState({ username: '', password: '' })
  const [industries, setIndustries] = useState<{ code: string; name: string; label: string }[]>([])
  const [industry, setIndustry] = useState('cosmetic')
  const [picked, setPicked] = useState('')

  useEffect(() => {
    api
      .get('/auth/industries')
      .then((r) => {
        // 只展示 `visible !== false` 的行业（服装版后台保留、前端不出现 —— 客户 2026-10-17 口径）。
        const list = (r.data || []).filter((x: any) => x.visible !== false)
        setIndustries(list)
        // 优先级：URL 上的 ?industry= > 上次登录记住的行业 > 列表第一个。
        // 旧入口页 `/enter.html?industry=food` 就是靠这个参数把行业带过来的。
        const fromUrl = new URLSearchParams(window.location.search).get('industry')
        if (fromUrl && list.some((x: any) => x.code === fromUrl)) {
          setIndustry(fromUrl)
          return
        }
        const saved = localStorage.getItem('gml_industry')
        if (saved && list.some((x: any) => x.code === saved)) setIndustry(saved)
        else if (list[0]) setIndustry(list[0].code)
      })
      .catch(() => setIndustries([{ code: 'cosmetic', name: '美妆连锁', label: '美妆连锁版' }]))
  }, [])

  // 餐饮版没有经销商 —— 这是业务形态，不是权限
  const roles = DEMO_ROLES.filter((r) => !r.industries || r.industries.includes(industry))

  useEffect(() => {
    if (!isDemo && picked) { setPicked(''); setForm({ username: '', password: '' }) }
  }, [isDemo, picked])

  const pickRole = (r: (typeof DEMO_ROLES)[number]) => {
    if (!isDemo) return
    setPicked(r.u)
    setForm({ username: r.u, password: r.p })
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (picked && !isDemo) return
    try {
      const u = await login(form.username, form.password, industry)
      toast('登录成功')
      // 门店店长登录后直达 POS 收银台
      nav(u?.role === 'store' ? '/pos' : '/')
    } catch (err: any) {
      toast(err.message || '登录失败', 'error')
    }
  }

  return (
    <div className="suite-login">
      <aside className="suite-login-story" aria-label="产品介绍">
        <div className="suite-login-brand">
          <div className="suite-login-mark">{PRODUCT_GLYPH}</div>
          <div>
            <div className="text-[17px] font-semibold">{PRODUCT_NAME}</div>
            <div className="text-[12px] text-white/70 mt-1">{PRODUCT_SUBTITLE}</div>
          </div>
        </div>
        <div className="suite-login-story-copy">
          <p className="text-[13px] font-medium text-white/70 mb-4">企业业务工作空间</p>
          <h1>采购、库存与销售<br />让业务记录清楚可查</h1>
          <p className="text-[14px] leading-7 text-white/75 mt-5 mb-7">
            从业务单据进入，核对到货、出入库、发货和往来记录，按岗位办理日常工作。
          </p>
          <div className="grid grid-cols-2 gap-3">
            {[
              ['采购', '订单与到货记录'],
              ['库存', '批次与出入库明细'],
              ['销售', '订单与发货记录'],
              ['往来', '应收应付与收付款登记']
            ].map(([name, description]) => (
              <div key={name} className="rounded-lg border border-white/20 p-3">
                <div className="text-[15px] font-medium">{name}</div>
                <div className="text-[12px] text-white/70 mt-1 leading-5">{description}</div>
              </div>
            ))}
          </div>
        </div>
        <div className="text-[12px] leading-6 text-white/70">
          <div className="flex items-center gap-2"><Sparkles size={14} />{isDemo ? 'DEMO 演示环境 · 数据为程序生成的虚构样例' : '企业账号 · 按授权范围使用'}</div>
          <p className="mt-2">{enabled('agent_access') ? '当前演示开放 MCP，操作仍受角色权限与人工确认约束。' : '功能以当前实例已启用的范围为准。'}</p>
        </div>
      </aside>

      <main className="suite-login-main">
        <div className="suite-login-card">
          <div className="lg:hidden mb-6 flex items-center gap-3">
            <div className="suite-brand-mark">{PRODUCT_GLYPH}</div>
            <div>
              <div className="text-[16px] font-semibold text-ink-900">{PRODUCT_NAME}</div>
              <div className="text-[12px] text-ink-600 mt-0.5">{PRODUCT_SUBTITLE}</div>
            </div>
          </div>
          <div className="mb-5">
            <div className="text-[12px] text-brand-700 font-medium mb-1">企业工作空间</div>
            <h2 className="text-[24px] font-semibold text-ink-900">登录</h2>
            <p className="text-[13px] text-ink-600 mt-2 leading-6">
              {isDemo ? '选择行业和演示角色，或使用自己的账号登录。' : '选择所属行业，使用管理员为你开通的账号登录。'}
            </p>
          </div>
          {sessionNotice && <div role="status" className="mb-4 rounded-lg border border-brand-200 bg-brand-50 p-3 text-[13px] text-brand-800">{sessionNotice}<button type="button" className="link ml-3" onClick={dismissSessionNotice}>关闭提示</button></div>}
          <CapabilityStatus />

          <section className="suite-login-section" aria-labelledby="login-industry-heading">
            <h3 id="login-industry-heading" className="suite-login-section-title">① 行业版本 <span className="font-normal text-ink-600">· 选择本次使用的业务版本</span></h3>
            <div className="suite-login-choices grid grid-cols-2 gap-2">
              {industries.map((x) => {
                const m = INDUSTRY_META[x.code] || INDUSTRY_META.cosmetic
                return (
                  <button key={x.code} type="button" onClick={() => setIndustry(x.code)} className="suite-login-option" aria-pressed={x.code === industry}>
                    <div className="flex items-center gap-2 text-ink-900">
                      <span className="text-[16px] leading-none" aria-hidden="true">{m.emoji}</span>
                      <span className="text-[14px] font-medium">{x.label}</span>
                    </div>
                    <div className="text-[12px] mt-1 leading-5 text-ink-600">{isDemo ? m.sample : '按企业已配置的数据使用'}</div>
                  </button>
                )
              })}
            </div>
          </section>

          {/* Public demo credentials remain gated by the server-confirmed runtime mode. */}
          {isDemo && <section className="suite-login-section" aria-labelledby="login-role-heading">
            <h3 id="login-role-heading" className="suite-login-section-title">② 演示角色 <span className="font-normal text-ink-600">· 点选后填入账号密码（共 {roles.length} 个）</span></h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {roles.map((role) => (
                <button key={role.u} type="button" onClick={() => pickRole(role)} className="suite-login-option" aria-pressed={picked === role.u}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-medium text-ink-900">{role.label}</span>
                    <span className="text-[11px] text-ink-600 tabular-nums shrink-0">{role.u} / {role.p}</span>
                  </div>
                  <div className="text-[12px] text-ink-600 mt-1 leading-5">{role.scope}</div>
                </button>
              ))}
            </div>
            {industry === 'food' && <p className="text-[12px] text-ink-600 mt-2 leading-5">连锁餐饮版为总部直营门店，没有经销商，因此不列经销商账号。</p>}
          </section>}

          <form onSubmit={submit} className="flex flex-col gap-3">
            <h3 className="suite-login-section-title !mb-0">{isDemo ? '③ 账号密码' : '账号密码'}</h3>
            <Field label="账号" required>
              <input className="input" value={picked && !isDemo ? '' : form.username} onChange={(event) => { setForm({ ...form, username: event.target.value }); setPicked('') }} placeholder="请输入账号" autoComplete="username" />
            </Field>
            <Field label="密码" required>
              <input className="input" type="password" value={picked && !isDemo ? '' : form.password} onChange={(event) => { setForm({ ...form, password: event.target.value }); setPicked('') }} placeholder="请输入密码" autoComplete="current-password" />
            </Field>
            <button type="submit" className="btn-primary w-full !h-10 mt-1" disabled={loading} aria-busy={loading || undefined}>{loading ? '登录中…' : '登录'}</button>
          </form>

          <nav className="mt-5 pt-4 border-t border-ink-200 flex flex-wrap gap-2" aria-label="其他入口与手册">
            <a href="/pos" target="_blank" rel="noreferrer" className="btn-ghost btn-sm"><Monitor size={14} />门店 POS</a>
            {enabled('public_mall') && <a href="/mall" target="_blank" rel="noreferrer" className="btn-ghost btn-sm">线上商城 H5</a>}
            {isDemo && <a href="/docs/demo-flow.html" target="_blank" rel="noreferrer" className="btn-ghost btn-sm"><PlayCircle size={14} />演示手册</a>}
            <a href="/docs/manual.html" target="_blank" rel="noreferrer" className="btn-ghost btn-sm"><BookOpen size={14} />操作手册</a>
          </nav>
          {isDemo && <p className="mt-4 text-[12px] text-ink-600 leading-6">本系统为演示环境：商品、客户、门店、单据均为程序生成的虚构样例，不含真实商业数据。账号密码见上方角色卡片。</p>}
        </div>
      </main>
    </div>
  )
}
