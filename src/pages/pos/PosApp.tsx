/**
 * ============================================================================
 * 文件标识：src/pages/pos/PosApp.tsx ｜ PosApp（页面，未取到标题）
 * ============================================================================
 * 【职责】PosApp（页面，未取到标题）（页面）
 * 【入口】/pos
 * 【主要接口】/auth/login、/pos/context、/pos/products、/pos/quote、/pos/orders、/pos/stocks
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
 * 页面：PosApp（页面，未取到标题）
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import api, { getAuthSnapshot, getUser, isCurrentSession } from '../../api/client'
import { useAuth } from '../../store/auth'
import { useAccountSets } from '../../hooks/account-sets'
import { CapabilityStatus } from '../../components/CapabilityGate'
import { useFetch } from '../../components/ui'
import {
  Search, ShoppingBag, Package, LogOut, ClipboardList, Warehouse,
  Upload, Plus, Minus, Trash2, User, Inbox,
  ClipboardCheck, Banknote, PackageMinus, ArrowRight, ArrowLeft, ArrowDown,
  Utensils, Sparkles, Soup, Beef, Leaf, CupSoda, Droplets, ScanLine, Clock3, Check, type LucideIcon
} from 'lucide-react'
import { PAY_METHODS, ShiftCenter, CashDropPanel, StoreOps } from './ShiftPanels'
import { ScopeBlocked, isBlocked, type FetchFailure } from '../../components/ScopeNotice'
import { toFailure, usePosPermissions } from './usePosPermissions'
import { selectPosActions } from '../../utils/pos-actions'

/** 依赖 /pos/context（需要 pos.view）的页签；库存 / 要货 / 收货 / 缴款 / 订单各有自己的权限点与失败提示，不能被 context 的 403 一并挡掉 */
const CTX_TABS: string[] = ['cash', 'shift', 'storeop']
type PosTheme = 'food' | 'cosmetic' | 'default'
type PosSkin = {
  title: string; caption: string; catalog: string; basket: string; icon: LucideIcon; art: string | null
  categories: ReadonlyArray<readonly [string, RegExp, LucideIcon]>
}
const POS_THEMES: Record<PosTheme, PosSkin> = {
  food: {
    title: '天意门店收银', caption: '连锁餐饮 · 门店工作台', catalog: '点单菜单', basket: '当前点单',
    icon: Utensils, art: '/pos-art/restaurant-sign-in.jpg',
    categories: [
      ['米饭与面食', /米饭|面食|主食/, Utensils],
      ['菜品与套餐', /菜品|套餐/, ShoppingBag],
      ['锅底', /锅底|汤底/, Soup],
      ['肉禽水产', /牛肉|猪肉|禽类|鱼类|虾蟹贝|肉类|水产/, Beef],
      ['蔬菜豆蛋', /叶菜|根茎|菌菇|豆制|蛋制|蔬菜/, Leaf],
      ['饮品', /饮品|饮料/, CupSoda]
    ]
  },
  cosmetic: {
    title: '丽人专柜收银', caption: '美妆零售 · 门店工作台', catalog: '专柜商品', basket: '当前交易',
    icon: Sparkles, art: '/pos-art/beauty-sign-in.jpg',
    categories: [
      ['护肤', /精华|化妆水|面霜|眼部|面膜|护理|护肤|乳液/, Droplets],
      ['彩妆', /唇|底妆|粉底|眼妆|彩妆/, Sparkles],
      ['香氛', /香氛|香水/, Leaf],
      ['洗护', /头发|头皮|洗护/, Droplets],
      ['防晒', /防晒/, Sparkles]
    ]
  },
  default: {
    title: '门店收银 POS', caption: '伴圆 ERP', catalog: '门店商品', basket: '当前订单',
    icon: ShoppingBag, art: null, categories: []
  }
}
const posTheme = (industry?: string): PosTheme => industry === 'food' || industry === 'cosmetic' ? industry : 'default'
const TAB_KEYS = ['cash', 'shift', 'drop', 'storeop', 'stock', 'requisition', 'receive', 'orders'] as const
type TabKey = (typeof TAB_KEYS)[number]

/** 门店 POS 收银：独立触屏界面，本地单 + 日结上传总部 */
export default function PosApp() {
  const nav = useNavigate()
  const { token, user, industry: authIndustry, sessionRevision, loading: loginBusy, login: authenticate, logout, sessionNotice } = useAuth()
  const [ctx, setCtx] = useState<any>(null)
  const [ctxFailure, setCtxFailure] = useState<FetchFailure>({})
  const [sp, setSp] = useSearchParams()
  const requestedIndustry = sp.get('industry') || ''
  const { accountSets, code, select, error: accountSetError, loading: accountSetsLoading, reload: reloadAccountSets } = useAccountSets(requestedIndustry || authIndustry)
  const hasSession = Boolean(token && user)
  const requestedAccountSet = accountSets.find(accountSet => accountSet.code === requestedIndustry)
  const selectedAccountSet = accountSets.find(accountSet => accountSet.code === code)
  // URL 只可选择服务端公开的账套；核验期间先不挂载旧账套的收银组件。
  const checkingRequestedAccount = hasSession && Boolean(requestedIndustry) && requestedIndustry !== authIndustry && !requestedAccountSet && (accountSetsLoading || Boolean(accountSetError))
  const switchingAccountSet = Boolean(requestedAccountSet && requestedAccountSet.code !== authIndustry)
  const showLogin = !hasSession || switchingAccountSet || sp.get('switch') === '1'
  const theme = posTheme(showLogin ? selectedAccountSet?.code : authIndustry)
  const skin = POS_THEMES[theme]
  const Emblem = skin.icon
  const contextSession = useMemo(() => getAuthSnapshot(), [token, sessionRevision, authIndustry])
  const contextSessionRef = useRef<typeof contextSession | null>(null)
  contextSessionRef.current = showLogin || checkingRequestedAccount ? null : contextSession
  // 登录表单出现或会话改变后，旧收银请求的回调不能继续刷新上下文。
  const reloadContext = useCallback(async () => {
    if (contextSessionRef.current !== contextSession || !isCurrentSession(contextSession)) return
    try {
      const r: any = await api.get('/pos/context')
      if (contextSessionRef.current === contextSession && isCurrentSession(contextSession)) { setCtx(r.data || r); setCtxFailure({}) }
    } catch (error: any) {
      if (contextSessionRef.current === contextSession && isCurrentSession(contextSession)) setCtxFailure(toFailure(error))
    }
  }, [contextSession])
  // 支持 /pos?tab=receive 直达指定页签（演示 / 分享链接）。
  // `close` 是老链接里的「日结上传」——批次 E 之后日结并入「交班核款」，
  // 这里保留别名做重定向，否则书签和截图脚本会打到一个空页签上。
  const requestedTab = sp.get('tab')
  const tab: TabKey = requestedTab === 'close' ? 'shift' : TAB_KEYS.find(key => key === requestedTab) ?? 'cash'
  const openTab = (key: TabKey) => setSp(previous => {
    const next = new URLSearchParams(previous)
    if (key === 'cash') next.delete('tab')
    else next.set('tab', key)
    return next
  }, { replace: true })

  // 登录态
  const [u, setU] = useState('')
  const [p, setP] = useState('')
  const [loginErr, setLoginErr] = useState('')

  const login = async () => {
    if (loginBusy || accountSetsLoading || accountSetError || !selectedAccountSet || !u || !p) return
    try {
      await authenticate(u, p, selectedAccountSet.code)
      setP('')
      setLoginErr('')
      // 登录选中的账套后移除一次性选择，保留 tab 等原链接参数。
      setSp(previous => {
        const next = new URLSearchParams(previous)
        next.delete('industry')
        next.delete('switch')
        return next
      }, { replace: true })
    } catch (e: any) {
      setLoginErr(e.message || '登录失败')
    }
  }

  useEffect(() => {
    contextSessionRef.current = showLogin || checkingRequestedAccount ? null : contextSession
    setCtx(null)
    setCtxFailure({})
    void reloadContext()
    return () => { if (contextSessionRef.current === contextSession) contextSessionRef.current = null }
  }, [contextSession, reloadContext, showLogin, checkingRequestedAccount])

  if (checkingRequestedAccount) {
    return <div className="suite-pos suite-pos-login min-h-screen flex items-center justify-center p-4" data-pos-theme={posTheme(authIndustry)}><div role="status" className="text-center text-sm">
      <p>{accountSetError ? '暂时无法确认集团账套，请重新加载。' : '正在确认集团账套…'}</p>
      {accountSetError && <button type="button" className="btn mt-3" onClick={reloadAccountSets} disabled={accountSetsLoading || loginBusy}>重新加载</button>}
    </div></div>
  }

  if (showLogin) {
    return (
      <main className="suite-pos suite-pos-login" data-pos-theme={theme}>
        <div className="pos-login-layout">
          <aside className="pos-login-story" aria-label={skin.caption}>
            {skin.art && <img className="pos-login-photo" src={skin.art} alt="" />}
            <div className="pos-login-story-copy">
              <span className="pos-login-emblem"><Emblem size={24} aria-hidden="true" /></span>
              <h2>{skin.title}</h2>
              <p>{skin.caption}</p>
            </div>
          </aside>
          <section className="pos-login-panel">
            <div className="pos-login-card">
              <h1>{hasSession ? '切换账套' : '门店登录'}</h1>
              <p className="pos-login-hint">选择账套后，使用门店账号继续。</p>
              <CapabilityStatus />
              <form className="pos-login-fields" onSubmit={event => { event.preventDefault(); void login() }}>
                <label htmlFor="pos-account-set">集团账套</label>
                <select id="pos-account-set" className="input" value={code} disabled={accountSetsLoading || loginBusy || Boolean(accountSetError) || !accountSets.length}
                  onChange={event => { select(event.target.value); setP(''); setLoginErr('') }} required>
                  {!accountSets.length && <option value="">{accountSetsLoading ? '正在加载集团账套…' : '暂无可用集团账套'}</option>}
                  {accountSets.map(accountSet => <option key={accountSet.code} value={accountSet.code}>{accountSet.accountSetName}</option>)}
                </select>
                {accountSetError && <div role="alert" className="mb-3 text-sm text-red-600">{typeof accountSetError === 'string' ? accountSetError : '暂时无法加载集团账套，请重试。'}<button type="button" className="link ml-2" onClick={reloadAccountSets} disabled={accountSetsLoading || loginBusy}>重新加载</button></div>}
                <label htmlFor="pos-user">门店账号</label>
                <input id="pos-user" className="input" autoComplete="username" placeholder="账号" value={u} onChange={(e) => setU(e.target.value)} autoFocus required />
                <label htmlFor="pos-password">门店密码</label>
                <input id="pos-password" className="input" autoComplete="current-password" type="password" placeholder="密码" value={p}
                  onChange={(e) => setP(e.target.value)} required />
                {sessionNotice && <p role="status" className="mb-3 text-sm text-amber-700">{sessionNotice}</p>}
                {loginErr && <div role="alert" className="text-[12px] text-red-500 mb-2">{loginErr}</div>}
                <button type="submit" className="btn-primary w-full" disabled={!u || !p || !selectedAccountSet || accountSetsLoading || Boolean(accountSetError) || loginBusy} aria-busy={loginBusy || undefined}>{loginBusy ? '登录中…' : '登录'}</button>
              </form>
              <button type="button" className="pos-login-back" onClick={() => nav('/login')}><ArrowLeft size={15} />总部管理后台入口</button>
            </div>
          </section>
        </div>
      </main>
    )
  }

  return (
    <div className="suite-pos flex flex-col" data-pos-theme={theme}>
      <header className="pos-header">
        <div className="pos-identity">
          <span className="pos-emblem"><Emblem size={22} aria-hidden="true" /></span>
          <div className="pos-context">
            <h1>{ctx?.store?.name || skin.title}</h1>
            <div className="pos-subtitle">
              {[user?.accountSetName, user?.name, ctx?.warehouse?.name].filter(Boolean).join(' · ')}
            </div>
          </div>
        </div>
        <div className="pos-header-tools">
          {ctx && <span className="pos-shift-state" data-open={ctx.shift?.status === 'open'}><Clock3 size={14} aria-hidden="true" />{ctx.shift?.status === 'open' ? '营业中' : ctx.shift ? '待核款' : '未开班'}</span>}
          {ctx && <span className="pos-pending">待上传 <strong>{ctx.local_orders ?? 0}</strong> 单</span>}
          <button type="button" className="pos-header-button" onClick={() => setSp(previous => {
            const next = new URLSearchParams(previous)
            next.set('switch', '1')
            return next
          }, { replace: true })}>切换账套</button>
          <button type="button" className="pos-header-button" onClick={() => nav('/login')}>后台</button>
          <button type="button" className="pos-icon-button"
            aria-label="退出全部后台会话" onClick={() => { void logout() }}>
            <LogOut size={17} aria-hidden="true" />
          </button>
        </div>
      </header>

      {/* 内容区 */}
      <div className="pos-workspace flex-1 overflow-hidden">
        {isBlocked(ctxFailure) && CTX_TABS.includes(tab) && (
          <div className="p-3">
            <ScopeBlocked failure={ctxFailure} onRetry={reloadContext} />
          </div>
        )}
        {!(isBlocked(ctxFailure) && CTX_TABS.includes(tab)) && <>
        {tab === 'cash' && <Cashier theme={theme} canOpenShift={Boolean(ctx && !ctx.shift)} onShift={() => openTab('shift')} onSynced={reloadContext} />}
        {tab === 'shift' && <ShiftCenter ctx={ctx} reloadCtx={reloadContext} />}
        {tab === 'drop' && <CashDropPanel />}
        {tab === 'storeop' && <StoreOps ctx={ctx} />}
        {tab === 'stock' && <StoreStock />}
        {tab === 'requisition' && <StoreRequisition />}
        {tab === 'receive' && <StoreReceive />}
        {tab === 'orders' && <LocalOrders />}
        </>}
      </div>

      {/* 底部 Tab（触屏友好）。8 个页签在手机宽度下放不下 —— 横向可滚，
          而不是缩成谁也点不准的 4px 间隙。 */}
      <nav aria-label="门店工作任务" className="pos-nav">
        {([
          ['cash', '收银', ShoppingBag],
          ['shift', '交班核款', ClipboardCheck],
          ['drop', '缴款', Banknote],
          ['storeop', '退货盘点', PackageMinus],
          ['stock', '店内库存', Warehouse],
          ['requisition', '要货申请', Package],
          ['receive', '门店收货', Inbox],
          ['orders', '本机单据', ClipboardList]
        ] as const).map(([k, label, Icon]) => (
          <button type="button" key={k} aria-pressed={tab === k} onClick={() => openTab(k)}>
            <Icon size={19} aria-hidden="true" />
            <span className="pos-nav-caption">{label}</span>
          </button>
        ))}
      </nav>
    </div>
  )
}

type PosProduct = {
  sku_id: number; sku_code: string; product_name: string; sku_name?: string; spec?: string
  category_name?: string; brand_name?: string; unit?: string; price_retail: number; price_member?: number; store_stock?: number
}
type CartLine = PosProduct & { qty: number }
type PosQuote = {
  pay_amount: number; goods_amount?: number; member_discount?: number; member?: { level_name?: string }
  promotion_discount?: number; points_discount?: number; points_used?: number; applied_codes?: string[]; over_discounted?: boolean
}
const posCurrency = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const money = (amount: number) => `¥${posCurrency.format(amount)}`

function categoryOf(product: PosProduct, theme: PosTheme) {
  const name = product.category_name?.trim() || '其他'
  const group = POS_THEMES[theme].categories.find(([, match]) => match.test(name))
  return { name: group?.[0] || name, icon: group?.[2] || Package }
}

function variantOf(product: PosProduct) {
  const sku = product.sku_name || ''
  const label = sku.startsWith(product.product_name) ? sku.slice(product.product_name.length).trim() : sku
  return [label, product.spec && !label.includes(product.spec) ? product.spec : ''].filter(Boolean).join(' · ')
}

/** 收银台：商品、当前单和收款在同一个屏幕。 */
function Cashier({ theme, canOpenShift, onShift, onSynced }: {
  theme: PosTheme; canOpenShift: boolean; onShift: () => void; onSynced: () => void
}) {
  const skin = POS_THEMES[theme]
  const [kw, setKw] = useState('')
  const [category, setCategory] = useState('')
  const [cart, setCart] = useState<CartLine[]>([])
  const [member, setMember] = useState('')
  const [pay, setPay] = useState('wxpay')
  const [discount, setDiscount] = useState(0)
  const [busy, setBusy] = useState(false)
  const [submitError, setSubmitError] = useState('')
  const [lastOrder, setLastOrder] = useState<{ doc_no?: string; pay_amount: number } | null>(null)
  const [quote, setQuote] = useState<{ key: string; value?: PosQuote; error?: string } | null>(null)
  const [quoteAttempt, retryQuote] = useState(0)
  const checkoutRef = useRef<HTMLElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const orderInProgress = useRef(false)
  const { data, loading, error, reload } = useFetch<PosProduct[]>('/pos/products', { kw })
  const products = data ?? []
  const productGroups = products.map(product => ({ product, group: categoryOf(product, theme) }))
  const categories = [...new Map(productGroups.map(({ group }) => [group.name, group])).values()]
  const selected = categories.some(item => item.name === category) ? category : ''
  const visibleProducts = selected ? productGroups.filter(({ group }) => group.name === selected) : productGroups

  const add = (product: PosProduct) => {
    setSubmitError('')
    setCart(lines => lines.some(line => line.sku_id === product.sku_id)
      ? lines.map(line => line.sku_id === product.sku_id ? { ...line, qty: line.qty + 1 } : line)
      : [...lines, { ...product, qty: 1 }])
  }

  const changeQty = (id: number, change: number) => setCart(lines => (
    lines.map(line => line.sku_id === id ? { ...line, qty: line.qty + change } : line).filter(line => line.qty > 0)
  ))
  const unitPrice = (product: PosProduct) => member && product.price_member ? product.price_member : product.price_retail
  const totalQty = cart.reduce((sum, line) => sum + line.qty, 0)
  const goodsAmount = cart.reduce((sum, line) => sum + line.qty * unitPrice(line), 0)
  const itemsKey = JSON.stringify(cart.map(({ sku_id, qty }) => ({ sku_id, qty })))
  const quoteKey = JSON.stringify([itemsKey, member, discount, quoteAttempt])

  useEffect(() => {
    setQuote(null)
    if (itemsKey === '[]') return
    let active = true
    const session = getAuthSnapshot()
    void api.post('/pos/quote', {
      items: JSON.parse(itemsKey),
      member_phone: member || undefined,
      discount_amount: discount
    }).then(result => {
      if (active && isCurrentSession(session)) setQuote({ key: quoteKey, value: result.data as PosQuote })
    }).catch(error => {
      if (active && isCurrentSession(session)) setQuote({ key: quoteKey, error: error.message || '试算失败' })
    })
    return () => { active = false }
  }, [itemsKey, member, discount, quoteKey])

  const currentQuote = quote?.key === quoteKey ? quote : null
  const amount = currentQuote?.value
  const selectCategory = (name: string) => {
    setCategory(name)
    if (gridRef.current) gridRef.current.scrollTop = 0
  }
  const search = (value: string) => {
    setKw(value)
    selectCategory('')
  }

  const submit = async () => {
    if (!cart.length || !amount || orderInProgress.current) return
    const session = getAuthSnapshot()
    orderInProgress.current = true
    setBusy(true)
    setSubmitError('')
    try {
      const result = await api.post('/pos/orders', {
        items: JSON.parse(itemsKey),
        member_phone: member || undefined,
        pay_method: pay,
        discount_amount: discount
      })
      if (!isCurrentSession(session)) return
      setLastOrder(result.data)
      setCart([])
      setDiscount(0)
      setMember('')
      search('')
      if (!kw) void reload()
      onSynced()
    } catch (error: any) {
      if (isCurrentSession(session)) setSubmitError(error.message || '收款失败，请重试。')
    } finally {
      orderInProgress.current = false
      if (isCurrentSession(session)) setBusy(false)
    }
  }

  return (
    <div className="pos-cashier">
      <section className="pos-catalog" aria-labelledby="pos-catalog-title">
        <div className="pos-catalog-heading">
          <div>
            <h2 id="pos-catalog-title">{skin.catalog}</h2>
            <p>{loading ? '正在读取商品…' : `${visibleProducts.length} 个规格`}</p>
          </div>
          <button type="button" className="pos-jump-cart" onClick={() => checkoutRef.current?.scrollIntoView({ block: 'start' })}>
            <ShoppingBag size={16} aria-hidden="true" />{skin.basket}{totalQty > 0 && ` · ${totalQty}`}<ArrowDown size={14} aria-hidden="true" />
          </button>
          <label className="pos-search">
            <ScanLine size={21} aria-hidden="true" />
            <input className="input" aria-label="搜索或扫码" placeholder="扫码或输入商品名称 / 条码 / 编码"
              value={kw} onChange={event => search(event.target.value)} autoFocus />
            {kw && <button type="button" className="pos-clear-search" onClick={() => search('')}>清除</button>}
          </label>
        </div>
        <div className="pos-catalog-body">
          <div className="pos-categories" role="group" aria-label="商品分类">
            <button type="button" aria-pressed={!selected} onClick={() => selectCategory('')}>
              <Package size={17} aria-hidden="true" />全部
            </button>
            {categories.map(({ name, icon: Icon }) => (
              <button type="button" key={name} aria-pressed={selected === name} onClick={() => selectCategory(name)}>
                <Icon size={17} aria-hidden="true" />{name}
              </button>
            ))}
          </div>
          <div className="pos-product-area" ref={gridRef} aria-busy={loading || undefined}>
            {error ? <div className="pos-catalog-message" role="alert"><span>{error}</span><button type="button" className="btn" onClick={reload}>重新加载</button></div> :
              loading ? <p className="pos-catalog-message" role="status">正在加载商品…</p> :
                visibleProducts.length ? (
                  <div className="pos-product-grid">
                    {visibleProducts.map(({ product, group }) => {
                      const Icon = group.icon
                      return (
                        <button type="button" className="pos-product" key={product.sku_id} disabled={busy} onClick={() => add(product)}>
                          <span className="pos-product-meta"><Icon size={19} aria-hidden="true" /><span>{theme === 'cosmetic' ? product.brand_name || group.name : product.category_name || group.name}</span></span>
                          <span className="pos-product-name">{product.product_name}</span>
                          <span className="pos-product-spec">{variantOf(product) || product.sku_code}</span>
                          <span className="pos-product-bottom">
                            <span>
                              <strong>{money(product.price_retail)}</strong>
                              <span className="pos-product-stock">库存 {product.store_stock ?? 0}</span>
                            </span>
                            <span className="pos-add-mark"><Plus size={18} aria-hidden="true" /></span>
                          </span>
                        </button>
                      )
                    })}
                  </div>
                ) : <div className="pos-catalog-message"><Search size={27} aria-hidden="true" /><span>未找到商品</span></div>}
          </div>
        </div>
      </section>

      <section className="pos-checkout" ref={checkoutRef} aria-labelledby="pos-basket-title">
        <div className="pos-checkout-heading">
          <div className="pos-basket-title">
            <span className="pos-basket-icon"><ShoppingBag size={20} aria-hidden="true" /></span>
            <h2 id="pos-basket-title">{skin.basket}</h2>
            <span className="pos-basket-count">共 {totalQty} 件</span>
          </div>
          {canOpenShift && <button type="button" className="pos-open-shift" onClick={onShift}>去开班<ArrowRight size={15} aria-hidden="true" /></button>}
        </div>
        <label className="pos-member">
          <User size={17} aria-hidden="true" />
          <input className="input" aria-label="会员手机号" placeholder="会员手机号（可享会员价）" value={member} disabled={busy}
            onChange={event => setMember(event.target.value)} />
        </label>
        <div className="pos-cart">
          {cart.length === 0 && <div className="pos-empty-cart"><ShoppingBag size={30} aria-hidden="true" />
            <p className="pos-empty-desktop">点击左侧商品加入购物车</p>
            <p className="pos-empty-mobile">点选商品后会显示在这里</p>
          </div>}
          {cart.map(line => (
            <div key={line.sku_id} className="pos-cart-line">
              <div className="pos-cart-label">
                <strong>{line.product_name}</strong>
                <span>{[variantOf(line), money(unitPrice(line))].filter(Boolean).join(' · ')}</span>
              </div>
              <div className="pos-quantity">
                <button type="button" disabled={busy} aria-label={`减少 ${line.product_name}`} onClick={() => changeQty(line.sku_id, -1)}><Minus size={14} aria-hidden="true" /></button>
                <span className="tabular-nums">{line.qty}</span>
                <button type="button" disabled={busy} aria-label={`增加 ${line.product_name}`} onClick={() => changeQty(line.sku_id, 1)}><Plus size={14} aria-hidden="true" /></button>
              </div>
              <button type="button" className="pos-remove-line" disabled={busy} aria-label={`移除 ${line.product_name}`}
                onClick={() => setCart(lines => lines.filter(item => item.sku_id !== line.sku_id))}><Trash2 size={16} aria-hidden="true" /></button>
            </div>
          ))}
        </div>
        <div className="pos-payment">
          <div className="pos-total-row"><span>商品合计</span><strong>{money(amount?.goods_amount ?? goodsAmount)}</strong></div>
          {Boolean(amount?.member_discount) && <div className="pos-discount-row"><span>会员折扣{amount?.member?.level_name ? `（${amount.member.level_name}）` : ''}</span><span>-{money(amount?.member_discount ?? 0)}</span></div>}
          {Boolean(amount?.promotion_discount) && <div className="pos-discount-row"><span>活动优惠{amount?.applied_codes?.length ? `（${amount.applied_codes.join('、')}）` : ''}</span><span>-{money(amount?.promotion_discount ?? 0)}</span></div>}
          {Boolean(amount?.points_discount) && <div className="pos-discount-row"><span>积分抵现（{amount?.points_used} 分）</span><span>-{money(amount?.points_discount ?? 0)}</span></div>}
          <div className="pos-payment-summary">
            <label>手工让利<input className="input" type="number" min="0" step="0.01" value={discount || ''} placeholder="0" disabled={busy}
              onChange={event => setDiscount(Math.max(0, Number(event.target.value) || 0))} /></label>
            <div className="pos-amount-due"><span>应收</span><strong>{amount ? money(amount.pay_amount) : cart.length ? '—' : money(0)}</strong></div>
          </div>
          {amount?.over_discounted && <p className="pos-payment-note">手工让利已超过应付金额，将按 ¥0 收取。</p>}
          {currentQuote?.error && <p className="pos-payment-note" role="alert">{currentQuote.error} <button type="button" className="link" onClick={() => retryQuote(attempt => attempt + 1)}>重新试算</button></p>}
          {submitError && <p className="pos-payment-note" role="alert">{submitError}</p>}
          <div className="pos-pay-methods" role="group" aria-label="支付方式">
            {PAY_METHODS.map(({ key, icon: Icon, label }) => (
              <button type="button" key={key} aria-pressed={pay === key} disabled={busy} onClick={() => setPay(key)}>
                <Icon size={17} aria-hidden="true" />{label}
              </button>
            ))}
          </div>
          <button type="button" className="btn-primary pos-charge" disabled={!cart.length || !amount || busy} onClick={submit}>
            <span>{busy ? '提交中…' : amount ? `收款 ${money(amount.pay_amount)}` : cart.length && !currentQuote ? '收款 · 试算中' : '收款'}</span><ArrowRight size={19} aria-hidden="true" />
          </button>
          {lastOrder && <div className="pos-last-order" role="status"><Check size={16} aria-hidden="true" />已开单 {lastOrder.doc_no} · {money(lastOrder.pay_amount)}（日结时上传）</div>}
        </div>
      </section>
    </div>
  )
}

/** 门店库存 */
function StoreStock() {
  const [rows, setRows] = useState<any[]>([])
  const [kw, setKw] = useState('')
  useEffect(() => { api.get('/pos/stocks').then((r: any) => setRows(r.data || r)).catch(() => {}) }, [])
  const list = useMemo(() => (kw ? rows.filter((r) => `${r.product_name}${r.sku_code}`.includes(kw)) : rows), [kw, rows])
  return (
    <div className="p-3 h-full overflow-auto">
      <div className="flex items-center gap-2 mb-2.5">
        <input className="input max-w-xs" placeholder="搜索商品" value={kw} onChange={(e) => setKw(e.target.value)} />
        <span className="text-[12px] text-slate-400">共 {list.length} 个批次 · 本店仓实际库存</span>
      </div>
      <div className="bg-white border border-ink-300 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-[12px]">
            <thead className="bg-paper text-slate-500">
              <tr>
                <th className="px-3 py-2 text-left font-medium">商品</th>
                <th className="px-3 py-2 text-left font-medium">SKU</th>
                <th className="px-3 py-2 text-left font-medium">批次</th>
                <th className="px-3 py-2 text-right font-medium">现存</th>
                <th className="px-3 py-2 text-right font-medium">可用</th>
                <th className="px-3 py-2 text-left font-medium">到期日</th>
              </tr>
            </thead>
            <tbody>
              {list.map((r, i) => (
                <tr key={i} className="border-t border-ink-100">
                  <td className="px-3 py-1.5">{r.product_name} <span className="text-slate-400">{r.sku_name}</span></td>
                  <td className="px-3 py-1.5 font-mono text-slate-500">{r.sku_code}</td>
                  <td className="px-3 py-1.5 font-mono text-slate-500">{r.batch_no}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{r.qty_on_hand}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums text-brand-700">{r.qty_available}</td>
                  <td className="px-3 py-1.5 text-slate-500">{r.expire_date || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}

/** 本机单据 */
function LocalOrders() {
  const { permissions, currentUser } = usePosPermissions()
  const canVoid = selectPosActions({ permissions, currentUser }).order_void.visible
  const [rows, setRows] = useState<any[]>([])
  const [status, setStatus] = useState('local')
  const load = () => api.get('/pos/orders', { status }).then((r: any) => setRows(r.data || r)).catch(() => {})
  useEffect(() => { load() }, [status])
  const voidOrder = async (id: number) => {
    try { await api.post(`/pos/orders/${id}/void`, {}); load() } catch (e: any) { alert(e.message) }
  }
  return (
    <div className="p-3 h-full overflow-auto">
      <div className="flex items-center gap-2 mb-2.5">
        {[['local', '本机未上传'], ['synced', '已上传总部'], ['voided', '已作废']].map(([k, l]) => (
          <button key={k} onClick={() => setStatus(k)}
            className={`px-3 py-1 rounded text-[12px] border ${status === k ? 'bg-brand-700 text-white border-brand-700' : 'bg-white border-ink-300 text-slate-500'}`}>{l}</button>
        ))}
      </div>
      <div className="bg-white border border-ink-300 rounded-lg overflow-hidden">
        {rows.map((r) => (
          <div key={r.id} className="px-3 py-2 border-b border-ink-100 flex items-center gap-3 text-[12px]">
            <div className="flex-1 min-w-0">
              <div className="font-mono text-ink-900">{r.doc_no}</div>
              <div className="text-[11px] text-slate-400">
                {r.biz_date} · {r.item_count} 件 · {r.member_phone ? `会员 ${r.member_phone}` : '散客'}
                {r.sync_batch ? ` · 批次 ${r.sync_batch}` : ''}
              </div>
            </div>
            <div className="text-right">
              <div className="text-brand-700 font-medium tabular-nums">¥{r.pay_amount}</div>
              <div className="text-[11px] text-slate-400">{PAY_METHODS.find((m) => m.key === r.pay_method)?.label}</div>
            </div>
            {r.status === 'local' && canVoid && (
              <button className="text-[11px] text-red-500" onClick={() => voidOrder(r.id)}>作废</button>
            )}
          </div>
        ))}
        {!rows.length && <div className="text-center text-[12px] text-slate-400 py-10">暂无单据</div>}
      </div>
    </div>
  )
}

/** 门店向总部要货（补货申请 → 总部受理 → 转采购 / 配货调拨） */
function StoreRequisition() {
  const [kw, setKw] = useState('')
  const [products, setProducts] = useState<any[]>([])
  const [cart, setCart] = useState<any[]>([])
  const [myReqs, setMyReqs] = useState<any[]>([])
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [urgency, setUrgency] = useState('normal')

  const search = (q: string) => {
    setKw(q)
    api.get('/pos/products', { kw: q }).then((r: any) => setProducts(r.data || r)).catch(() => {})
  }
  const loadMine = () => api.get('/requisitions/store/mine').then((r: any) => setMyReqs(r.data || r)).catch(() => {})
  useEffect(() => {
    search('')
    loadMine()
  }, [])

  const add = (p: any) =>
    setCart((c) => {
      const hit = c.find((x) => x.sku_id === p.sku_id)
      if (hit) return c.map((x) => (x.sku_id === p.sku_id ? { ...x, qty: x.qty + 5 } : x))
      return [...c, { sku_id: p.sku_id, name: `${p.product_name} ${p.sku_name}`, sku_code: p.sku_code, qty: 10, store_stock: p.store_stock }]
    })
  const setQty = (id: number, q: number) =>
    setCart((c) => c.map((x) => (x.sku_id === id ? { ...x, qty: q } : x)))

  const submit = async () => {
    const items = cart.filter((x) => x.qty > 0).map((x) => ({ sku_id: x.sku_id, qty: x.qty }))
    if (!items.length) return
    setBusy(true)
    try {
      const r: any = await api.post('/requisitions/store', { items, urgency })
      setMsg(`要货单 ${r.data?.doc_no} 已提交，等待总部受理`)
      setCart([])
      loadMine()
    } catch (e: any) {
      setMsg(e.message || '提交失败')
    } finally {
      setBusy(false)
    }
  }

  const STATUS_TEXT: Record<string, string> = {
    submitted: '待受理', processing: '处理中', transferred: '已转采购',
    allocated: '已配货', completed: '已完成', rejected: '已驳回', cancelled: '已取消'
  }

  return (
    <div className="flex flex-col lg:flex-row h-full">
      <div className="flex-1 flex flex-col min-w-0 border-r border-ink-300">
        <div className="p-2.5 bg-white border-b border-ink-300">
          <div className="relative">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input className="input pl-9" placeholder="搜索要货商品（名称 / 条码 / 编码）" value={kw}
              onChange={(e) => search(e.target.value)} />
          </div>
        </div>
        <div className="flex-1 overflow-auto p-2.5 grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-2 content-start">
          {products.map((p) => (
            <button key={p.sku_id} onClick={() => add(p)}
              className="bg-white border border-ink-300 rounded-lg p-2.5 text-left hover:border-brand-600 hover:shadow-sm transition">
              <div className="text-[12px] font-medium text-ink-900 line-clamp-2 min-h-[32px]">{p.product_name}</div>
              <div className="text-[11px] text-slate-400 truncate">{p.sku_name}</div>
              <div className="text-[10px] text-slate-400 tabular-nums mt-1.5">店内现存 {p.store_stock ?? 0}</div>
            </button>
          ))}
          {!products.length && <div className="col-span-full text-center text-[12px] text-slate-400 py-10">未找到商品</div>}
        </div>
      </div>

      <div className="w-full lg:w-[340px] xl:w-[390px] bg-white flex flex-col shrink-0 max-h-[50vh] lg:max-h-none">
        <div className="px-3 py-2 border-b border-ink-300 flex items-center justify-between">
          <div className="text-[13px] font-medium text-ink-900 title-serif">要货清单</div>
          <select className="input h-8 w-24 text-[12px]" value={urgency} onChange={(e) => setUrgency(e.target.value)}>
            <option value="normal">正常</option>
            <option value="urgent">紧急</option>
          </select>
        </div>
        <div className="flex-1 overflow-auto">
          {cart.length === 0 && <div className="text-center text-[12px] text-slate-400 py-8">点击左侧商品加入要货清单</div>}
          {cart.map((x) => (
            <div key={x.sku_id} className="px-3 py-2 border-b border-ink-100 flex items-center gap-2">
              <div className="flex-1 min-w-0">
                <div className="text-[12px] text-ink-900 truncate">{x.name}</div>
                <div className="text-[11px] text-slate-400 font-mono">{x.sku_code}</div>
              </div>
              <div className="flex items-center gap-1">
                <button className="w-6 h-6 rounded border border-ink-300 flex items-center justify-center"
                  onClick={() => setQty(x.sku_id, Math.max(1, x.qty - 5))}><Minus size={12} /></button>
                <input className="w-12 h-6 text-center text-[12px] border border-ink-300 rounded tabular-nums" value={x.qty}
                  onChange={(e) => setQty(x.sku_id, Number(e.target.value) || 0)} />
                <button className="w-6 h-6 rounded border border-ink-300 flex items-center justify-center"
                  onClick={() => setQty(x.sku_id, x.qty + 5)}><Plus size={12} /></button>
                <button className="w-6 h-6 text-slate-300 hover:text-red-500"
                  onClick={() => setCart((c) => c.filter((i) => i.sku_id !== x.sku_id))}><Trash2 size={13} /></button>
              </div>
            </div>
          ))}
        </div>
        <div className="border-t border-ink-300 p-3">
          <div className="text-[12px] text-slate-500 mb-2 tabular-nums">
            共 {cart.length} 个 SKU / {cart.reduce((s, x) => s + Number(x.qty || 0), 0)} 件
          </div>
          <button className="btn-primary w-full" disabled={!cart.length || busy} onClick={submit}>
            {busy ? '提交中…' : '提交要货申请'}
          </button>
          {msg && <div className="mt-2 p-2 bg-brand-50 border border-brand-600/20 rounded text-[11px] text-brand-700">{msg}</div>}

          <div className="mt-3 border-t border-ink-200 pt-2">
            <div className="text-[12px] font-medium text-ink-900 mb-1.5">我的要货单</div>
            <div className="max-h-40 overflow-auto">
              {myReqs.slice(0, 10).map((r) => (
                <div key={r.id} className="py-1.5 border-b border-ink-100 flex items-center justify-between text-[11px]">
                  <div className="min-w-0">
                    <div className="font-mono text-ink-900 truncate">{r.doc_no}</div>
                    <div className="text-slate-400">{r.req_date} · {r.item_count} 项 · {r.total_qty} 件</div>
                  </div>
                  <span className={`shrink-0 px-1.5 py-0.5 rounded ${
                    r.status === 'rejected' ? 'bg-red-50 text-red-600'
                      : ['transferred', 'allocated', 'completed'].includes(r.status) ? 'bg-green-50 text-green-700'
                        : 'bg-amber-50 text-amber-700'}`}>
                    {STATUS_TEXT[r.status] || r.status}
                  </span>
                </div>
              ))}
              {!myReqs.length && <div className="text-[11px] text-slate-400 py-2">暂无要货记录</div>}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/** 门店收货：总部发货到店后按实际到货选择性收货（支持勾选部分行 / 短收，差异自动登记） */
function StoreReceive() {
  const [pending, setPending] = useState<any[]>([])
  const [history, setHistory] = useState<any[]>([])
  const [cur, setCur] = useState<any>(null)
  const [checked, setChecked] = useState<Record<number, boolean>>({})
  const [recv, setRecv] = useState<Record<number, number>>({})
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  const load = () =>
    api
      .get('/requisitions/store/shipments/mine')
      .then((r: any) => {
        const d = r.data || r
        const p = d.pending || []
        setPending(p)
        setHistory(d.history || [])
        return p
      })
      .catch(() => [])

  useEffect(() => {
    load().then((p: any[]) => {
      if (p?.[0]) open(p[0])
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const resetForm = (d: any) => {
    const c: Record<number, boolean> = {}
    const q: Record<number, number> = {}
    for (const it of d.items || []) {
      if (it.recv_qty == null) {
        c[it.id] = true
        q[it.id] = Number(it.ship_qty)
      }
    }
    setChecked(c)
    setRecv(q)
  }

  const open = async (row: any) => {
    setMsg('')
    try {
      const r: any = await api.get(`/requisitions/store/shipments/${row.id}`)
      const d = r.data || r
      setCur(d)
      resetForm(d)
    } catch (e: any) {
      setMsg(e.message || '加载失败')
    }
  }

  const submit = async () => {
    if (!cur) return
    const lines = Object.keys(checked)
      .filter((k) => checked[Number(k)])
      .map((k) => ({ item_id: Number(k), recv_qty: Number(recv[Number(k)] ?? 0) }))
    if (!lines.length) {
      setMsg('请选择要收货的明细行')
      return
    }
    setBusy(true)
    setMsg('')
    try {
      const r: any = await api.post(`/requisitions/store/shipments/${cur.id}/receive`, {
        lines,
        receiver: getUser()?.name
      })
      const d = r.data || r
      setCur(d)
      resetForm(d)
      const left = d.items?.filter((i: any) => i.recv_qty == null).length || 0
      setMsg(left ? `已收货，仍有 ${left} 行待收` : '收货完成，已全部入库')
      load()
    } catch (e: any) {
      setMsg(e.message || '收货失败')
    } finally {
      setBusy(false)
    }
  }

  const recvTotal = Object.keys(checked)
    .filter((k) => checked[Number(k)])
    .reduce((s, k) => s + (Number(recv[Number(k)]) || 0), 0)
  const pendingRows = cur?.items?.filter((i: any) => i.recv_qty == null) || []

  return (
    <div className="flex flex-col lg:flex-row h-full">
      {/* 左：待收货 + 历史 */}
      <div className="w-full lg:w-[330px] xl:w-[380px] bg-white border-r border-ink-300 flex flex-col shrink-0 max-h-[45vh] lg:max-h-none">
        <div className="px-3 py-2 border-b border-ink-300">
          <div className="text-[13px] font-medium text-ink-900 title-serif">待收货发货单</div>
          <div className="text-[11px] text-slate-400 mt-0.5">总部已发货到店，请按实际到货清点收货</div>
        </div>
        <div className="flex-1 overflow-auto">
          {pending.map((r) => (
            <button
              key={r.id}
              onClick={() => open(r)}
              className={`w-full text-left px-3 py-2.5 border-b border-ink-100 hover:bg-brand-50/40 ${
                cur?.id === r.id ? 'bg-brand-50' : ''
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[12px] text-ink-900">{r.doc_no}</span>
                <span
                  className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] ${
                    r.status === 'partial' ? 'bg-amber-50 text-amber-700' : 'bg-blue-50 text-blue-700'
                  }`}
                >
                  {r.status_name}
                </span>
              </div>
              <div className="text-[11px] text-slate-400 mt-1">
                {r.ship_date} · 发货 {r.total_qty} 件 · 待收 {r.pending_count} 行
              </div>
              <div className="text-[10px] text-slate-400 truncate mt-0.5">
                来源要货单 {r.requisition_doc_no || '—'} · {r.from_warehouse_name}
              </div>
            </button>
          ))}
          {!pending.length && <div className="text-center text-[12px] text-slate-400 py-10">暂无待收货发货单</div>}

          <div className="px-3 py-2 bg-slate-50 border-y border-ink-200 text-[12px] font-medium text-ink-900">
            收货历史
          </div>
          {history.slice(0, 8).map((r) => (
            <button key={r.id} onClick={() => open(r)} className="w-full text-left px-3 py-2 border-b border-ink-100 hover:bg-slate-50">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[12px] text-slate-600">{r.doc_no}</span>
                <span className="shrink-0 px-1.5 py-0.5 rounded text-[10px] bg-green-50 text-green-700">{r.status_name}</span>
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                发货 {r.total_qty} · 实收 {r.received_qty}
                {Number(r.diff_qty) ? <span className="text-red-500"> · 差异 {-Number(r.diff_qty)}</span> : null}
              </div>
            </button>
          ))}
          {!history.length && <div className="text-center text-[11px] text-slate-400 py-4">暂无收货记录</div>}
        </div>
      </div>

      {/* 右：收货操作 */}
      <div className="flex-1 flex flex-col min-w-0">
        {!cur && <div className="flex-1 flex items-center justify-center text-[13px] text-slate-400">请从左侧选择一张发货单开始收货</div>}
        {cur && (
          <>
            <div className="px-3 py-2.5 bg-white border-b border-ink-300">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <div className="text-[13px] font-medium text-ink-900 title-serif">发货单 {cur.doc_no}</div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    {cur.from_warehouse_name} → {cur.to_warehouse_name} · 发货日期 {cur.ship_date}
                    {cur.carrier ? ` · ${cur.carrier} ${cur.express_no || ''}` : ''}
                  </div>
                </div>
                <div className="text-[11px] text-slate-400 text-right">
                  <div>来源要货单 {cur.requisition_doc_no || '—'}</div>
                  <div>发货 {cur.total_qty} 件 · 已收 {cur.received_qty || 0} 件</div>
                </div>
              </div>
            </div>

            <div className="flex-1 overflow-auto">
              <table className="w-full text-[12px]">
                <thead className="bg-slate-50 text-slate-500 sticky top-0">
                  <tr>
                    <th className="text-left px-3 py-2 font-normal w-12">收货</th>
                    <th className="text-left px-2 py-2 font-normal">商品</th>
                    <th className="text-right px-2 py-2 font-normal w-20">发货量</th>
                    <th className="text-right px-2 py-2 font-normal w-24">实收数量</th>
                    <th className="text-right px-2 py-2 font-normal w-20">差异</th>
                    <th className="text-left px-2 py-2 font-normal w-28">状态</th>
                  </tr>
                </thead>
                <tbody>
                  {(cur.items || []).map((it: any) => {
                    const done = it.recv_qty != null
                    const val = recv[it.id] ?? 0
                    const diff = done ? Number(it.diff_qty || 0) : Number(val) - Number(it.ship_qty)
                    return (
                      <tr key={it.id} className="border-b border-ink-100">
                        <td className="px-3 py-2">
                          <input
                            type="checkbox"
                            disabled={done}
                            checked={!!checked[it.id]}
                            onChange={(e) => setChecked({ ...checked, [it.id]: e.target.checked })}
                          />
                        </td>
                        <td className="px-2 py-2">
                          <div className="text-ink-900">{it.product_name} {it.sku_name || ''}</div>
                          <div className="text-[11px] text-slate-400 font-mono">{it.sku_code}</div>
                          {it.batch_list?.length ? (
                            <div className="text-[10px] text-slate-400">
                              批次 {it.batch_list.map((b: any) => `${b.batchNo}×${b.qty}`).join(', ')}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-2 py-2 text-right tabular-nums">{it.ship_qty}</td>
                        <td className="px-2 py-2 text-right">
                          {done ? (
                            <span className="tabular-nums text-green-700">{it.recv_qty}</span>
                          ) : (
                            <input
                              className="w-16 h-7 text-center text-[12px] border border-ink-300 rounded tabular-nums"
                              type="number"
                              min={0}
                              max={Number(it.ship_qty)}
                              value={val}
                              disabled={!checked[it.id]}
                              onChange={(e) => setRecv({ ...recv, [it.id]: Number(e.target.value) })}
                            />
                          )}
                        </td>
                        <td className="px-2 py-2 text-right tabular-nums">
                          {diff ? <span className="text-red-600">{diff > 0 ? `+${diff}` : diff}</span> : <span className="text-slate-300">0</span>}
                        </td>
                        <td className="px-2 py-2">
                          {done ? (
                            <span className="px-1.5 py-0.5 rounded text-[10px] bg-green-50 text-green-700">已收</span>
                          ) : (
                            <span className="px-1.5 py-0.5 rounded text-[10px] bg-amber-50 text-amber-700">待收</span>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            <div className="border-t border-ink-300 bg-white p-3">
              {msg && (
                <div className="mb-2 p-2 bg-brand-50 border border-brand-600/20 rounded text-[11px] text-brand-700">{msg}</div>
              )}
              <div className="flex items-center justify-between gap-3">
                <div className="text-[12px] text-slate-500 tabular-nums">
                  本次收货 {Object.values(checked).filter(Boolean).length} 行 / {recvTotal} 件
                  {pendingRows.length ? ` · 剩余待收 ${pendingRows.length} 行` : ' · 已全部收完'}
                </div>
                <button className="btn-primary" disabled={busy || !['shipped', 'partial'].includes(cur.status)} onClick={submit}>
                  {busy ? '提交中…' : '确认收货入库'}
                </button>
              </div>
              {!['shipped', 'partial'].includes(cur.status) && (
                <div className="mt-2 text-[11px] text-slate-400">该发货单当前状态为「{cur.status_name}」，不可再收货。</div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
