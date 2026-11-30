/**
 * ============================================================================
 * 文件标识：src/pages/Login.tsx ｜ ERP 后台登录
 * ============================================================================
 * 【职责】选择业务行业并提交账号密码。角色由登录结果决定。
 * 【入口】/login，旧链接由静态入口跳转。
 * 【主要接口】/auth/industries、/auth/login（由 useAuth 调用）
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
import { PlayCircle, BookOpen, Monitor } from 'lucide-react'

export default function Login() {
  const { login, loading, sessionNotice, dismissSessionNotice } = useAuth()
  const { isDemo, enabled } = useRuntimeCapabilities()
  const nav = useNavigate()
  const [form, setForm] = useState({ username: '', password: '' })
  const [industries, setIndustries] = useState<{ code: string; name: string; label: string }[]>([])
  const [industry, setIndustry] = useState('cosmetic')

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

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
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
        <div className="flex flex-1 items-center">
          <p className="text-[30px] font-semibold leading-snug">采购、库存与销售工作台</p>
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
          <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
            <h1 className="text-[24px] font-semibold text-ink-900">登录</h1>
            {isDemo && <span className="tag bg-amber-50 text-amber-700">演示环境 · 虚构数据</span>}
          </div>
          {sessionNotice && <div role="status" className="mb-4 rounded-lg border border-brand-200 bg-brand-50 p-3 text-[13px] text-brand-800">{sessionNotice}<button type="button" className="link ml-3" onClick={dismissSessionNotice}>关闭提示</button></div>}
          <CapabilityStatus />

          <section className="suite-login-section" aria-labelledby="login-industry-heading">
            <h2 id="login-industry-heading" className="suite-login-section-title">行业版本</h2>
            <div className="suite-login-choices grid grid-cols-2 gap-2">
              {industries.map((x) => (
                <button key={x.code} type="button" onClick={() => setIndustry(x.code)} className="suite-login-option text-[14px] font-medium text-ink-900" aria-pressed={x.code === industry}>
                  {x.label}
                </button>
              ))}
            </div>
          </section>

          <form onSubmit={submit} className="flex flex-col gap-3">
            <Field label="账号" required>
              <input className="input" value={form.username} onChange={(event) => setForm({ ...form, username: event.target.value })} placeholder="请输入账号" autoComplete="username" required />
            </Field>
            <Field label="密码" required>
              <input className="input" type="password" value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} placeholder="请输入密码" autoComplete="current-password" required />
            </Field>
            <button type="submit" className="btn-primary w-full !h-10 mt-1" disabled={loading} aria-busy={loading || undefined}>{loading ? '登录中…' : '登录'}</button>
          </form>

          <nav className="mt-5 pt-4 border-t border-ink-200 flex flex-wrap gap-2" aria-label="其他入口与手册">
            <a href="/pos" target="_blank" rel="noreferrer" className="btn-ghost btn-sm"><Monitor size={14} />门店 POS</a>
            {enabled('public_mall') && <a href="/mall" target="_blank" rel="noreferrer" className="btn-ghost btn-sm">线上商城 H5</a>}
            {isDemo && <a href="/docs/demo-flow.html" target="_blank" rel="noreferrer" className="btn-ghost btn-sm"><PlayCircle size={14} />演示手册</a>}
            <a href="/docs/manual.html" target="_blank" rel="noreferrer" className="btn-ghost btn-sm"><BookOpen size={14} />操作手册</a>
          </nav>
        </div>
      </main>
    </div>
  )
}
