/**
 * ============================================================================
 * 文件标识：src/pages/Login.tsx ｜ ERP 后台登录
 * ============================================================================
 * 【职责】选择集团公司账套并提交账号密码。账套和角色由登录结果决定。
 * 【入口】/login、/dealer-login，旧链接由静态入口跳转。
 * 【主要接口】/auth/industries、/auth/login（由 useAuth 调用）
 * ============================================================================
 */

import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../store/auth'
import { useRuntimeCapabilities } from '../store/runtime-capabilities'
import { CapabilityStatus } from '../components/CapabilityGate'
import { Field, toast } from '../components/ui'
import { PRODUCT_NAME, PRODUCT_SUBTITLE, PRODUCT_GLYPH } from '../constants/brand'
import { PlayCircle, BookOpen, Monitor, Users2 } from 'lucide-react'
import { useAccountSets } from '../hooks/account-sets'
import { hasDealer } from '../constants/capabilities'

const COVER_TITLE = '新一代 AI 驱动 ERP'

export default function Login({ dealerEntry = false }: { dealerEntry?: boolean }) {
  const { login, loading, token, industry, sessionNotice, dismissSessionNotice } = useAuth()
  const { isDemo, enabled } = useRuntimeCapabilities()
  const nav = useNavigate()
  const [params] = useSearchParams()
  const [form, setForm] = useState({ username: '', password: '' })
  const [loginError, setLoginError] = useState('')
  const { accountSets, code, select, error, loading: loadingSets, reload } = useAccountSets(params.get('industry') || industry, { dealerOnly: dealerEntry })
  const dealerPortalAvailable = accountSets.some((accountSet) => accountSet.code === code && accountSet.dealerPortal === true)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!code || loadingSets || error || loading) return
    setLoginError('')
    try {
      const u = await login(form.username, form.password, code, dealerEntry ? 'dealer' : undefined)
      toast('登录成功')
      const destination = u?.primary_role_inactive ? '/' : u?.role === 'dealer' && hasDealer(code) ? '/order-center' : u?.role === 'store' ? '/pos' : '/'
      nav(destination, { replace: true })
    } catch (err: any) {
      setLoginError(err.message || '登录失败')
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
          <div className="max-w-xl">
            <p className="text-[32px] font-semibold leading-snug xl:text-[40px]">{COVER_TITLE}</p>
            <p className="mt-3 text-[16px] leading-relaxed text-white/80">连接业务与财务，让集团协同更顺畅。</p>
          </div>
        </div>
      </aside>

      <main className="suite-login-main">
        <div className="suite-login-card">
          <div className="lg:hidden mb-6 flex items-center gap-3">
            <div className="suite-brand-mark">{PRODUCT_GLYPH}</div>
            <div>
              <div className="text-[16px] font-semibold text-ink-900">{PRODUCT_NAME}</div>
              <div className="text-[12px] text-ink-600 mt-0.5">{COVER_TITLE}</div>
            </div>
          </div>
          <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
            <h1 className="text-[24px] font-semibold text-ink-900">{dealerEntry ? '经销商登录' : token ? '切换账套' : '登录'}</h1>
            {isDemo && <span className="tag bg-amber-50 text-amber-700">演示环境 · 虚构数据</span>}
          </div>
          {sessionNotice && <div role="status" className="mb-4 rounded-lg border border-brand-200 bg-brand-50 p-3 text-[13px] text-brand-800">{sessionNotice}<button type="button" className="link ml-3" onClick={dismissSessionNotice}>关闭提示</button></div>}
          <CapabilityStatus />

          <form onSubmit={submit} className="flex flex-col gap-3">
            <Field label="公司账套">
              <select
                className="input"
                name="account-set"
                value={code}
                disabled={loading || loadingSets || !!error || !accountSets.length}
                onChange={(event) => {
                  select(event.target.value)
                  setForm((value) => ({ ...value, password: '' }))
                  setLoginError('')
                }}
                required
              >
                {!code && <option value="">{loadingSets ? '正在读取账套…' : error ? '账套读取失败' : '暂无可用账套'}</option>}
                {accountSets.map((accountSet) => (
                  <option key={accountSet.code} value={accountSet.code}>{accountSet.accountSetName}</option>
                ))}
              </select>
            </Field>
            {error && <p role="alert" className="text-sm text-ink-600">无法读取账套。 <button type="button" className="link" onClick={reload}>重试</button></p>}
            <Field label="账号" required>
              <input className="input" value={form.username} onChange={(event) => setForm({ ...form, username: event.target.value })} placeholder="请输入账号" autoComplete="username" required />
            </Field>
            <Field label="密码" required>
              <input className="input" type="password" value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} placeholder="请输入密码" autoComplete="current-password" required />
            </Field>
            {loginError && <p role="alert" className="text-sm text-red-700">{loginError}</p>}
            <button type="submit" className="btn-primary w-full !h-10 mt-1" disabled={loading || loadingSets || !!error || !code} aria-busy={loading || undefined}>{loading ? '登录中…' : '登录'}</button>
            {!dealerEntry && token && !loading && <Link className="link self-center text-sm" to="/">返回当前账套</Link>}
          </form>

          <nav className="mt-5 pt-4 border-t border-ink-200 flex flex-wrap gap-2" aria-label="其他入口与手册">
            {dealerEntry ? (
              <Link to="/login" className="btn-ghost btn-sm">返回 ERP 登录</Link>
            ) : (
              <>
                <a href={code ? `/pos?industry=${encodeURIComponent(code)}` : '/pos'} target="_blank" rel="noreferrer" className="btn-ghost btn-sm"><Monitor size={14} />门店 POS</a>
                {dealerPortalAvailable && <Link to={`/dealer-login?industry=${encodeURIComponent(code)}`} className="btn-ghost btn-sm"><Users2 size={14} />经销商登录</Link>}
                {enabled('public_mall') && <a href="/mall" target="_blank" rel="noreferrer" className="btn-ghost btn-sm">线上商城 H5</a>}
                {isDemo && <a href="/docs/demo-flow.html" target="_blank" rel="noreferrer" className="btn-ghost btn-sm"><PlayCircle size={14} />演示手册</a>}
              </>
            )}
            <a href="/docs/manual.html" target="_blank" rel="noreferrer" className="btn-ghost btn-sm"><BookOpen size={14} />操作手册</a>
          </nav>
        </div>
      </main>
    </div>
  )
}
