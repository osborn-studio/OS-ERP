/**
 * ============================================================================
 * 文件标识：src/pages/Login.tsx ｜ ERP 后台登录
 * ============================================================================
 * 【职责】选择集团公司账套并提交账号密码。账套和角色由登录结果决定。
 * 【入口】/login，旧链接由静态入口跳转。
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
import { PlayCircle, BookOpen, Monitor } from 'lucide-react'
import { useAccountSets } from '../hooks/account-sets'

export default function Login() {
  const { login, loading, token, industry, sessionNotice, dismissSessionNotice } = useAuth()
  const { isDemo, enabled } = useRuntimeCapabilities()
  const nav = useNavigate()
  const [params] = useSearchParams()
  const [form, setForm] = useState({ username: '', password: '' })
  const { accountSets, code, select, error, loading: loadingSets, reload } = useAccountSets(params.get('industry') || industry)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!code || loadingSets || error || loading) return
    try {
      const u = await login(form.username, form.password, code)
      toast('登录成功')
      // 门店店长登录后直达 POS 收银台
      nav(u?.role === 'store' ? '/pos' : '/', { replace: true })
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
            <h1 className="text-[24px] font-semibold text-ink-900">{token ? '切换账套' : '登录'}</h1>
            {isDemo && <span className="tag bg-amber-50 text-amber-700">演示环境 · 虚构数据</span>}
          </div>
          {sessionNotice && <div role="status" className="mb-4 rounded-lg border border-brand-200 bg-brand-50 p-3 text-[13px] text-brand-800">{sessionNotice}<button type="button" className="link ml-3" onClick={dismissSessionNotice}>关闭提示</button></div>}
          <CapabilityStatus />

          <form onSubmit={submit} className="flex flex-col gap-3">
            <fieldset disabled={loading || loadingSets}>
              <legend className="suite-login-section-title">公司账套</legend>
              {loadingSets ? <p role="status" className="text-sm text-ink-600">正在读取账套…</p> : error ? (
                <p role="alert" className="text-sm text-ink-600">无法读取账套，请稍后重试。 <button type="button" className="link" onClick={reload}>重试</button></p>
              ) : !accountSets.length ? <p role="status" className="text-sm text-ink-600">暂无可用账套。</p> : (
                <div className="grid gap-2">
                  {accountSets.map((accountSet) => (
                    <label key={accountSet.code} className={`flex min-h-11 cursor-pointer items-center gap-2.5 rounded-md border px-3 py-2 text-sm text-ink-900 ${code === accountSet.code ? 'border-brand-500 bg-brand-50 font-medium' : 'border-ink-200 hover:bg-ink-50'}`}>
                      <input type="radio" name="account-set" className="accent-brand-600" checked={code === accountSet.code} onChange={() => {
                        select(accountSet.code)
                        setForm((value) => ({ ...value, password: '' }))
                      }} />
                      {accountSet.accountSetName}
                    </label>
                  ))}
                </div>
              )}
            </fieldset>
            <Field label="账号" required>
              <input className="input" value={form.username} onChange={(event) => setForm({ ...form, username: event.target.value })} placeholder="请输入账号" autoComplete="username" required />
            </Field>
            <Field label="密码" required>
              <input className="input" type="password" value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} placeholder="请输入密码" autoComplete="current-password" required />
            </Field>
            <button type="submit" className="btn-primary w-full !h-10 mt-1" disabled={loading || loadingSets || !!error || !code} aria-busy={loading || undefined}>{loading ? '登录中…' : '登录'}</button>
            {token && !loading && <Link className="link self-center text-sm" to="/">返回当前账套</Link>}
          </form>

          <nav className="mt-5 pt-4 border-t border-ink-200 flex flex-wrap gap-2" aria-label="其他入口与手册">
            <a href={code ? `/pos?industry=${encodeURIComponent(code)}` : '/pos'} target="_blank" rel="noreferrer" className="btn-ghost btn-sm"><Monitor size={14} />门店 POS</a>
            {enabled('public_mall') && <a href="/mall" target="_blank" rel="noreferrer" className="btn-ghost btn-sm">线上商城 H5</a>}
            {isDemo && <a href="/docs/demo-flow.html" target="_blank" rel="noreferrer" className="btn-ghost btn-sm"><PlayCircle size={14} />演示手册</a>}
            <a href="/docs/manual.html" target="_blank" rel="noreferrer" className="btn-ghost btn-sm"><BookOpen size={14} />操作手册</a>
          </nav>
        </div>
      </main>
    </div>
  )
}
