/**
 * ============================================================================
 * 文件标识：src/components/Layout.tsx ｜ 应用外壳（侧栏菜单 / 顶栏 / 用户菜单）
 * ============================================================================
 * 【菜单可见性有两个正交维度，别合成一个】
 *   · `roles`      —— 这个**人**能不能看（权限）；
 *   · `industries` —— 这个**行业版本**有没有这个概念（业务形态）。
 *   例：经销商是"美妆/服装有、连锁餐饮没有"，与"谁能看经销商"是两件事。
 *
 * 【隐藏菜单 ≠ 安全边界】
 *   这里只做**界面收敛**。接口侧该拒的仍然拒（`requirePerm` / `requireRole`）；
 *   行业级隐藏另有 `src/App.tsx` 的 `<DealerOnly>` 路由守卫兜"直接贴地址"。
 *
 * 【改这里要注意】
 *   · 新增菜单项：同时确认 `App.tsx` 有对应 `<Route>`，否则是死链；
 *   · 新增一级分组时想清楚它回答什么问题（这一栏是"业务域"还是"配置"），
 *     放错会让客户按业务找功能时找不到。
 * ============================================================================
 */
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useEffect, useRef, useState } from 'react'
import {
  LayoutDashboard, Package, ShoppingCart, ShoppingBag, Boxes, Users2,
  Store, Globe, Settings, ChevronDown, LogOut, Menu, Factory, BarChart3, Sparkles, Wrench, ClipboardList, Wallet, ShieldCheck, Ticket, Bot, Search, X, BookOpen, PlayCircle, ArrowUpRight, PanelLeftClose, PanelLeftOpen
} from 'lucide-react'
import { useAuth, ROLE_LABEL } from '../store/auth'
// 产品名的唯一出处（见 src/constants/brand.ts）
import { PRODUCT_NAME, PRODUCT_SUBTITLE, PRODUCT_GLYPH } from '../constants/brand'
import { Modal, ToastHost } from './ui'
import { workspaceEntries, searchWorkspaceEntries, currentWorkspaceEntry, recentWorkspaceEntries } from '../utils/workspace-navigation'
import { useRuntimeCapabilities, type RuntimeCapability } from '../store/runtime-capabilities'
import { CapabilityStatus } from './CapabilityGate'
import { hasDealer } from '../constants/capabilities'
import { canOpenWorkspaceTask, type WorkspaceAccount } from '../constants/role-workspaces'
import ChangePasswordDialog from './ChangePasswordDialog'

/**
 * 菜单项。
 *
 * `roles` / `industries` 是**两个独立的可见性维度**，不要合成一个：
 *   · `roles`      —— 这个**人**能不能看（权限）；
 *   · `industries` —— 这个**行业版本**有没有这个概念（业务形态）。
 * 两者是正交的：经销商是"美妆/服装有、连锁餐饮没有"（业务形态），
 * 而"谁能看经销商"是权限。混在一起写会让"餐饮管理员看不见经销商"被误读成权限不足。
 *
 * ⚠️ 隐藏菜单只是**界面收敛**，不是权限边界：接口侧该拒的仍然拒（见 `routes/*` 的 requirePerm/requireRole）。
 *    菜单藏起来但接口能调，是"看起来安全"；接口拦住而菜单留着，是"看得见用不了"——
 *    后者对客户更友好，所以本文件只做前者（收敛），不假装它是安全措施。
 */
type MenuChild = { key: string; label: string; path: string; roles?: string[]; industries?: string[]; capability?: RuntimeCapability }
type MenuItem = {
  key: string
  label: string
  icon?: any
  path?: string
  children?: MenuChild[]
  roles?: string[]
  /** 不填 = 所有行业都有；填了就是白名单 */
  industries?: string[]
  capability?: RuntimeCapability
}

/**
 * 角色族（菜单授权用）。
 *
 * 为什么不在每个菜单项里直接写角色名：
 *   10 个角色 × 17 个菜单 = 写一百多处，加一个新角色要改十几处，漏一处就是"这个角色点进去 403"。
 *   这里把角色按**职责族**归并，菜单只引用族名；新增角色时只改这一张表。
 *
 * ⚠️ `admin` 不在任何族里 —— `canSee()` 对 admin 直接放行（管理员看全部）。
 * ⚠️ 族里没有 `viewer`：访客只拿"能看懂演示"的那几组，单独挂在下面几个菜单上。
 */
const ROLE_GROUPS: Record<string, string[]> = {
  exec: ['boss'], // 老板：全公司只读 + 关键审批
  supply: ['scm', 'purchase'], // 供应链主管 + 采购员
  stock: ['scm', 'purchase', 'warehouse'], // 再加仓管
  sell: ['scm', 'sales'], // 销售（供应链主管看得到，便于回答"货去哪了"）
  money: ['finance'], // 财务
  shop: ['store'], // 门店店长
  dealer: ['dealer'], // 经销商
  viewer: ['viewer'] // 只读访客
}
/** 取若干族的角色并集（自动去重） */
const rolesOf = (...groups: string[]) => [...new Set(groups.flatMap((g) => ROLE_GROUPS[g] || []))]

/** 菜单表：**导出**给「角色与权限」页做"这个角色能看到哪些菜单"的预览 ——
 *  预览必须与真实渲染同源，否则那一页会变成"说明书和实物不一致"。 */
export const MENUS: MenuItem[] = [
  { key: 'dashboard', label: '工作台', icon: LayoutDashboard, path: '/' },
  { key: 'ai', label: 'AI 数据承接台', icon: Sparkles, path: '/ai', roles: rolesOf('exec', 'supply', 'sell', 'money', 'viewer') },
  // 订货中心：门店要货与经销商订货的统一入口（模块 12A）
  { key: 'order-center', label: '订货中心', icon: ShoppingBag, path: '/order-center', roles: rolesOf('exec', 'supply', 'sell', 'shop', 'dealer') },
  {
    key: 'master', label: '主数据', icon: Package, roles: rolesOf('exec', 'supply', 'sell', 'stock'), children: [
      { key: 'products', label: '商品档案', path: '/master/products' },
      { key: 'bundles', label: '组合装档案', path: '/master/bundles' },
      { key: 'brands', label: '品牌与品类', path: '/master/brands' },
      { key: 'partners', label: '供应商 / 经销商', path: '/master/partners' },
      { key: 'org', label: '仓库与门店', path: '/master/org' },
      { key: 'barcode', label: '条码 / 序列号识别', path: '/master/barcode' },
      // 出入库单据类型：客户可自行新建（客户口径），所以它要出现在主数据里而不是藏在代码里
      { key: 'invtxntypes', label: '出入库单据类型', path: '/master/inv-txn-types' }
    ]
  },
  {
    key: 'purchase', label: '供应链采购', icon: Factory, roles: rolesOf('exec', 'supply', 'stock', 'money'), children: [
      // 采购工作台放最前：它按九环节横排，是进采购域的门
      { key: 'pw', label: '采购工作台', path: '/purchase/workbench' },
      { key: 'prq', label: '请购单', path: '/purchase/requisitions' },
      { key: 'po', label: '采购订单', path: '/purchase/orders' },
      { key: 'pr', label: '收货单', path: '/purchase/receipts' },
      { key: 'qc', label: '采购质检', path: '/purchase/inspections' },
      { key: 'pi', label: '采购发票', path: '/purchase/invoices', roles: rolesOf('exec', 'supply', 'money') },
      { key: 'prc', label: '采购对账', path: '/purchase/reconciliations' },
      { key: 'pst', label: '采购结算', path: '/purchase/settlements', roles: rolesOf('exec', 'supply', 'money') },
      { key: 'pay', label: '付款单', path: '/purchase/payments', roles: rolesOf('exec', 'supply', 'money') },
      { key: 'ap', label: '应付台账', path: '/purchase/payables', roles: rolesOf('exec', 'supply', 'money') },
      { key: 'cat', label: '供货目录', path: '/purchase/catalog' },
      { key: 'prt', label: '采购退货', path: '/purchase/returns' }
    ]
  },
  { key: 'outsourcing', label: '委外管理', icon: Wrench, path: '/outsourcing/orders', roles: rolesOf('exec', 'supply', 'stock') },
  {
    key: 'plan', label: '计划与生产', icon: ClipboardList, roles: rolesOf('exec', 'supply', 'stock'), children: [
      { key: 'summary', label: '净需求汇总', path: '/plan/summary' },
      { key: 'production', label: '生产订单', path: '/plan/production' },
      // 制造中心：BOM / 领料 / 完工入库。放在生产订单之后 ——
      // 前面几页回答「要做什么」，这一页回答「照什么做、领什么料、入什么库」。
      { key: 'mfg', label: '制造中心（BOM / 领料 / 完工）', path: '/manufacture' }
    ]
  },
  {
    // 质量管理独立成组：质检的来源已经不止采购（生产完工、在库复检都进来了），
    // 挂在采购菜单下会让人以为它只管到货。采购质检（模块 07）保留一个入口做存量查询。
    key: 'quality', label: '质量管理', icon: ShieldCheck, roles: rolesOf('exec', 'supply', 'stock'), children: [
      { key: 'qccenter', label: '质量中心', path: '/quality/qc' },
      { key: 'purchaseqc', label: '采购质检（存量）', path: '/purchase/inspections' }
    ]
  },
  {
    key: 'sales', label: '销售管理', icon: ShoppingCart, roles: rolesOf('exec', 'supply', 'sell', 'money'), children: [
      { key: 'so', label: '销售订单', path: '/sales/orders' },
      // 报价在订单之前：先有价，才有单
      { key: 'quotes', label: '销售报价单', path: '/sales/quotes' },
      { key: 'credit', label: '信用控制', path: '/sales/credit' },
      { key: 'sd', label: '发货单', path: '/sales/deliveries' },
      // 开票排在发货之后：货发了，才谈得上开票
      { key: 'si', label: '销售发票', path: '/sales/invoices', roles: rolesOf('exec', 'supply', 'sell', 'money') },
      { key: 'srt', label: '销售退货', path: '/sales/returns' }
    ]
  },
  {
    key: 'finance', label: '财务应收', icon: Wallet, roles: rolesOf('exec', 'money'), children: [
      // 应收与收款核销：钱收到了抵的是哪一笔，这里是唯一答案
      { key: 'ar', label: '应收与收款核销', path: '/finance/receivables' },
      // 业财一体凭证：业务做完之后**账上到底记了什么**。与"应收"分开成页 ——
      // 前者回答"谁欠我多少"，后者回答"这本账平不平"，两者的使用者与出错后果都不同。
      { key: 'accounting', label: '财务中心（凭证 / 试算平衡）', path: '/finance/accounting' },
      // 退款单：退货时登记的「待退款」在这里兑现成出账。
      // 与"应收"分开成页 —— 前者是**钱进来**（收款核销），这里是**钱出去**（退款），
      // 授权粒度也不同（谁能放钱）。
      { key: 'refunds', label: '退款管理', path: '/finance/refunds' },
      // 财务报表：与"财务中心"分开成页 ——
      // 前者回答"**账记对了吗**"（凭证平不平、总账平不平），
      // 本页回答"**账读出来是什么**"（有多少家底、赚了多少、钱怎么来的）。
      // 授权粒度也不同：看报表 / 改报表口径 / 关账 / 改期初是四个独立的权限点。
      { key: 'reports', label: '财务报表（资产负债 / 利润 / 现金流）', path: '/finance/reports' },
      // 报表口径：与「财务报表」分开成页 ——
      // 前者回答"**这份账读出来是什么**"（给看数的人），
      // 本页回答"**它的结构是谁定的、改过什么**"（给管会计政策的人）。
      // 授权也分开了：`finance.report.view` 看报表，`finance.report.config` 改口径。
      // 这一页在批次 S 之前根本不存在，而接口与文档早就写着"会计政策，可追溯改过什么"。
      { key: 'report-config', label: '报表口径（会计政策 · 变更留痕）', path: '/finance/report-config' }
    ]
  },
  {
    key: 'oms', label: '线上 OMS', icon: Globe, roles: rolesOf('exec', 'supply', 'sell'), children: [
      { key: 'platforms', label: '平台店铺', path: '/oms/platforms' },
      { key: 'orders', label: '线上订单', path: '/oms/orders' },
      { key: 'qimen', label: '奇门对接中心', path: '/oms/qimen', capability: 'qimen_gateway' },
      { key: 'logs', label: '同步日志', path: '/oms/logs' }
    ]
  },
  {
    // 营销独立成组：促销与会员是**定价与客户权益**，跟"线上订单从哪来"（OMS）是两件事。
    // 挂在 OMS 下会让人以为它只管线上渠道 —— 门店 POS 与经销商订货同样吃这套价格与等级。
    key: 'marketing', label: '营销管理', icon: Ticket, roles: rolesOf('exec', 'sell'), children: [
      { key: 'promo', label: '营销中心（促销 / 券 / 会员）', path: '/marketing/promo' }
    ]
  },
  {
    key: 'inventory', label: '存货管理', icon: Boxes, roles: rolesOf('exec', 'supply', 'stock', 'money', 'viewer'), children: [
      { key: 'stocks', label: '库存查询', path: '/inventory/stocks' },
      { key: 'availability', label: '可用量报表', path: '/inventory/availability' },
      { key: 'ledger', label: '收发存台账', path: '/inventory/ledger' },
      { key: 'costing', label: '存货核算与成本', path: '/inventory/costing' },
      { key: 'serials', label: '序列号管理', path: '/inventory/serials' },
      { key: 'assembly', label: '组装 / 拆卸', path: '/inventory/assembly' },
      { key: 'transfers', label: '调拨管理', path: '/inventory/transfers' },
      { key: 'checks', label: '盘点管理', path: '/inventory/checks' },
      { key: 'alerts', label: '库存预警', path: '/inventory/alerts' },
      { key: 'aging', label: '库龄 / 呆滞 / ABC', path: '/inventory/aging' }
    ]
  },
  {
    key: 'store', label: '线下门店', icon: Store, roles: rolesOf('exec', 'supply', 'shop'), children: [
      { key: 'monitor', label: 'POS 运营监控', path: '/store/monitor' },
      { key: 'req', label: '门店要货（历史单）', path: '/store/requisitions' },
      { key: 'ship', label: '门店发货单', path: '/store/shipments' },
      { key: 'posorders', label: '门店单据明细', path: '/store/pos-orders' }
    ]
  },
  {
    // 经销商是"美妆 / 服装"的分销形态；**连锁餐饮没有经销商**（总部直营门店 + 供应商），
    // 所以这一组在连锁餐饮版里整体不出现（客户 2026-10-17 口径）。
    key: 'dealers', label: '经销商管理', icon: Users2, industries: ['cosmetic', 'apparel'], roles: rolesOf('exec', 'supply', 'sell'), children: [
      { key: 'overview', label: '经销商总览', path: '/dealers' },
      { key: 'dreq', label: '要货申请与计划（历史单）', path: '/dealers/requisitions' },
      { key: 'rebates', label: '返利管理', path: '/dealers/rebates' },
      { key: 'policies', label: '返点政策', path: '/dealers/policies' },
      { key: 'statements', label: '对账单（旧）', path: '/dealers/statements' },
      // 协议价与返利核销：挂在经销商组下是对的（主体都是经销商），
      // 但**独立成页**：它是政策与结算，不是客户档案。
      { key: 'channel', label: '渠道中心（协议价 / 返利核销）', path: '/dms/channel' }
    ]
  },
  {
    // AI 与 MCP 控制台：独立成一级入口（客户口径「最后有菜单，明确展示任何单据都有 MCP」）。
    // 放在「系统管理」之前而不是塞进它里面：这是**能力说明 + 覆盖核对**页，
    // 不是配置项，塞进系统管理会被当成"又一个设置页"而没人点。
    // 权限：看得到全部单据结构与权限点，属配置级信息 ⇒ 仅管理员（后端同样用 system.mcp.manage 拦）。
    key: 'mcp', label: 'AI 与 MCP 控制台', icon: Bot, path: '/system/mcp', roles: ['admin'], capability: 'agent_access'
  },
  {
    key: 'system', label: '系统管理', icon: Settings, roles: ['admin'], children: [
      { key: 'users', label: '用户与权限', path: '/system/users' },
      // 角色与权限：用户页管"谁是这个角色"，这一页管"这个角色能做什么"
      { key: 'roles', label: '角色与权限', path: '/system/roles' },
      // 只读矩阵：各角色在各类单据上的可见度 + 我自己的范围与绑定（AD11）；与上一项的区别是它不改权限
      { key: 'role-matrix', label: '角色与数据范围', path: '/system/role-matrix' },
      { key: 'kernel', label: '单据内核（状态机）', path: '/system/doc-kernel' },
      { key: 'codeno', label: '编码规则', path: '/system/code-rules' },
      { key: 'approval', label: '审批中心', path: '/system/approval' },
      { key: 'metrics', label: '数据口径字典', path: '/system/metrics' },
      // 系统参数：排在「口径字典」之后 —— 前者是"这个指标怎么算"，后者是"业务规则配成什么"。
      // 会计政策（结转目标科目 / 年结留存科目 / 应收口径）都在这页，改动必须写理由。
      { key: 'settings', label: '系统参数（配置与变更历史）', path: '/system/settings' },
      { key: 'notify', label: '消息推送', path: '/system/notify' },
      { key: 'imSync', label: '钉钉/飞书同步', path: '/system/im-sync' },
      { key: 'dict', label: '枚举字典', path: '/system/dict' },
      { key: 'ai', label: 'AI 查询日志', path: '/system/ai-logs' },
      { key: 'auditLogs', label: '审计日志', path: '/system/audit-logs' }
    ]
  },
  // 我的数据范围：不写 roles = 每个登录用户可见（Z6）。只描述调用者自己，所以不需要权限点。
  { key: 'my-scope', label: '我的数据范围', icon: ShieldCheck, path: '/system/my-scope' }
]

function canSee(roles: string[] | undefined, role: string) {
  if (!roles) return true
  return role === 'admin' || roles.includes(role)
}

/** 行业可见性：没写 `industries` = 所有行业都有；写了就是白名单 */
function inIndustry(industries: string[] | undefined, industry: string) {
  if (!industries) return true
  return industries.includes(industry)
}

/**
 * 按「人（role）+ 行业版本（industry）」收敛菜单。
 * 两个维度都在这里判，页面里不要再写一遍 —— 否则"某个入口在別处漏出来"就是必然。
 */
/** 对外导出：某角色在某行业下能看到的菜单（角色权限页的预览用，与真实渲染同一条判据） */
export function menusForRole(role: string, industry: string, enabled: (id: RuntimeCapability) => boolean = () => false, account?: WorkspaceAccount): { key: string; label: string; children?: { key: string; label: string }[] }[] {
  return filterMenus(role, industry, MENUS, enabled, account).map((m) => ({
    key: m.key,
    label: m.label,
    children: m.children ? m.children.map((c) => ({ key: c.key, label: c.label })) : undefined
  }))
}

function filterMenus(role: string, industry: string, menus: MenuItem[], enabled: (id: RuntimeCapability) => boolean, account?: WorkspaceAccount): MenuItem[] {
  const permitted = (path?: string) => !path || !account || canOpenWorkspaceTask(path, account)
  const out: MenuItem[] = []
  for (const m of menus) {
    if (m.key === 'order-center' && role === 'dealer' && !hasDealer(industry)) continue
    if (!canSee(m.roles, role) || !inIndustry(m.industries, industry) || (m.capability && !enabled(m.capability)) || !permitted(m.path)) continue
    if (m.children) {
      const ch = m.children.filter((c) => canSee(c.roles, role) && inIndustry(c.industries, industry) && (!c.capability || enabled(c.capability)) && permitted(c.path))
        .map((c) => c.key === 'partners' && !hasDealer(industry) ? { ...c, label: '供应商' } : c)
      if (!ch.length) continue
      out.push({ ...m, children: ch })
    } else {
      out.push(m)
    }
  }
  return out
}

export default function Layout() {
  const { user, logout, industry } = useAuth()
  const { enabled, isDemo } = useRuntimeCapabilities()
  const loc = useLocation()
  const navigate = useNavigate()
  const [collapsed, setCollapsed] = useState(false)
  const [openKeys, setOpenKeys] = useState<string[]>([])
  const [drawer, setDrawer] = useState(false)
  const [desktop, setDesktop] = useState(() => window.matchMedia('(min-width: 1024px)').matches)
  const [userMenu, setUserMenu] = useState(false)
  const [changingPassword, setChangingPassword] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [recentPaths, setRecentPaths] = useState<string[]>([])
  const sidebarRef = useRef<HTMLElement>(null)
  const workspaceRef = useRef<HTMLDivElement>(null)
  const drawerButtonRef = useRef<HTMLButtonElement>(null)
  const userMenuRef = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const drawerFocusTargetRef = useRef<'trigger' | 'main' | null>(null)
  const drawerFocusStateRef = useRef({ drawer, searchOpen })
  drawerFocusStateRef.current = { drawer, searchOpen }
  const verified = Array.isArray(user?.permissions) ? user : undefined
  const menus = filterMenus(user?.role || 'viewer', industry, MENUS, enabled, verified)
  const entries = workspaceEntries(menus)
  const current = currentWorkspaceEntry(entries, loc.pathname)
  const results = searchWorkspaceEntries(entries, query)
  const recentKey = `suite:erp:recent:${encodeURIComponent(String(user?.id || user?.username || 'anonymous'))}:${industry}`
  const recent = recentWorkspaceEntries(JSON.stringify(recentPaths), entries)
  const accountSetName = user?.accountSetName
  const roleName = user?.roleName || ROLE_LABEL[user?.role] || user?.role
  const inactiveKey = Array.isArray(user?.roles_inactive) ? user.roles_inactive.join(',') : ''
  const [dismissedNotice, setDismissedNotice] = useState('')
  const showRoleNotice = user?.notice_code === 'ROLE_INACTIVE_NOTICE' && !!user?.notice_message && dismissedNotice !== inactiveKey

  const closeDrawer = (target: 'trigger' | 'main' = 'trigger') => {
    drawerFocusTargetRef.current = target
    setDrawer(false)
  }

  useEffect(() => {
    const media = window.matchMedia('(min-width: 1024px)')
    const resize = () => { setDesktop(media.matches); if (media.matches) setDrawer(false) }
    media.addEventListener('change', resize)
    return () => media.removeEventListener('change', resize)
  }, [])

  useEffect(() => {
    if (sidebarRef.current) sidebarRef.current.inert = !desktop && !drawer
    if (workspaceRef.current) workspaceRef.current.inert = !desktop && drawer
    if (!drawer && drawerFocusTargetRef.current) {
      const target = drawerFocusTargetRef.current
      drawerFocusTargetRef.current = null
      // Restore only after the workspace is interactive, without stealing a search dialog's focus.
      const frame = window.requestAnimationFrame(() => {
        if (drawerFocusStateRef.current.drawer || drawerFocusStateRef.current.searchOpen) return
        const element = target === 'main'
          ? workspaceRef.current?.querySelector<HTMLElement>('#erp-main-content')
          : drawerButtonRef.current
        element?.focus()
      })
      return () => window.cancelAnimationFrame(frame)
    }
    if (!desktop && drawer) {
      sidebarRef.current?.querySelector<HTMLElement>('button, a')?.focus()
      const close = (event: KeyboardEvent) => {
        if (event.key === 'Escape') closeDrawer()
        if (event.key === 'Tab') {
          const nodes = [...(sidebarRef.current?.querySelectorAll<HTMLElement>('a[href], button:not([disabled])') || [])]
          const first = nodes[0], last = nodes[nodes.length - 1]
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
        }
      }
      document.addEventListener('keydown', close)
      return () => { document.removeEventListener('keydown', close); if (workspaceRef.current) workspaceRef.current.inert = false }
    }
  }, [desktop, drawer])

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault(); setQuery(''); setSearchOpen((value) => !value)
      }
      if (event.key === 'Escape') setUserMenu(false)
    }
    const outside = (event: PointerEvent) => {
      if (!userMenuRef.current?.contains(event.target as Node)) setUserMenu(false)
    }
    document.addEventListener('keydown', keydown)
    document.addEventListener('pointerdown', outside)
    return () => { document.removeEventListener('keydown', keydown); document.removeEventListener('pointerdown', outside) }
  }, [])

  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus()
  }, [searchOpen])

  useEffect(() => {
    setUserMenu(false); if (drawer) closeDrawer('main'); setSearchOpen(false)
    const hit = menus.find((menu) => menu.children?.some((child) => current?.path === child.path))
    if (hit) setOpenKeys((keys) => keys.includes(hit.key) ? keys : [...keys, hit.key])
    let paths: string[] = []
    try { paths = recentWorkspaceEntries(localStorage.getItem(recentKey), entries).map((entry) => entry.path) } catch { /* Storage can be unavailable in private sessions. */ }
    if (current) paths = [current.path, ...paths.filter((path) => path !== current.path)].slice(0, 6)
    setRecentPaths(paths)
    try { localStorage.setItem(recentKey, JSON.stringify(paths)) } catch { /* Navigation still works without persisted shortcuts. */ }
    // Recent entries are re-filtered against the currently visible menu on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loc.pathname, recentKey])

  const toggle = (key: string) => {
    if (collapsed && desktop) setCollapsed(false)
    setOpenKeys((keys) => keys.includes(key) ? keys.filter((item) => item !== key) : [...keys, key])
  }

  return (
    <div className="suite-shell">
      <ToastHost />
      <a href="#erp-main-content" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[100] focus:bg-white focus:p-3">跳到主要内容</a>
      {drawer && !desktop && <button type="button" className="suite-sidebar-overlay" aria-label="关闭导航菜单" onClick={() => closeDrawer()} />}
      <aside ref={sidebarRef} aria-label="ERP 功能导航" className={`suite-sidebar ${collapsed && desktop ? 'suite-sidebar-collapsed' : ''} ${drawer ? 'suite-sidebar-open' : ''}`}>
        <div className="suite-brand">
          <div className="suite-brand-mark" aria-hidden="true">{PRODUCT_GLYPH}</div>
          {(!collapsed || !desktop) && <div className="min-w-0 flex-1"><div className="suite-brand-name">{PRODUCT_NAME}</div><div className="suite-brand-meta" title={PRODUCT_SUBTITLE}>{PRODUCT_SUBTITLE}</div></div>}
          {!desktop && <button type="button" className="btn-ghost btn-sm !px-1.5" aria-label="关闭导航菜单" onClick={() => closeDrawer()}><X size={16} /></button>}
        </div>
        <nav className="flex-1 overflow-y-auto py-3" aria-label="业务模块">
          {(!collapsed || !desktop) && <div className="suite-nav-section">业务工作空间</div>}
          {menus.map((menu) => {
            const Icon = menu.icon
            if (menu.path) return <NavLink key={menu.key} to={menu.path} end={menu.path === '/'} title={menu.label} className="suite-nav-item" onClick={() => { if (!desktop) closeDrawer('main') }}>
              {Icon && <Icon size={17} aria-hidden="true" />}{(!collapsed || !desktop) && <span>{menu.label}</span>}
            </NavLink>
            const open = openKeys.includes(menu.key)
            const active = menu.children?.some((child) => current?.path === child.path)
            return <div className="suite-nav-group" key={menu.key}>
              <button type="button" className={`suite-nav-button ${active ? 'is-active' : ''}`} title={menu.label} aria-label={menu.label} aria-expanded={open && (!collapsed || !desktop)} aria-controls={`erp-nav-${menu.key}`} onClick={() => toggle(menu.key)}>
                {Icon && <Icon size={17} aria-hidden="true" />}{(!collapsed || !desktop) && <><span className="flex-1 text-left">{menu.label}</span><ChevronDown size={14} className={open ? '' : '-rotate-90'} aria-hidden="true" /></>}
              </button>
              {open && (!collapsed || !desktop) && <div id={`erp-nav-${menu.key}`} className="suite-nav-items">
                {menu.children!.map((child) => <NavLink key={child.key} to={child.path} end className="suite-nav-item" title={child.label} onClick={() => { if (!desktop) closeDrawer('main') }}><span>{child.label}</span></NavLink>)}
              </div>}
            </div>
          })}
        </nav>
        <div className="suite-sidebar-footer">
          <div className={`flex ${collapsed && desktop ? 'flex-col' : 'flex-wrap'} gap-1`}>
            <a href="/docs/manual.html" target="_blank" rel="noreferrer" title="操作手册" aria-label="操作手册" className="suite-nav-item gap-1.5 px-2">
              <BookOpen size={16} aria-hidden="true" />{(!collapsed || !desktop) && '操作手册'}
            </a>
            {isDemo && (
              <a href="/docs/demo-flow.html" target="_blank" rel="noreferrer" title="演示手册" aria-label="演示手册" className="suite-nav-item gap-1.5 px-2">
                <PlayCircle size={16} aria-hidden="true" />{(!collapsed || !desktop) && '演示手册'}
              </a>
            )}
          </div>
          {desktop && <button type="button" className="suite-nav-button" onClick={() => setCollapsed((value) => !value)} aria-label={collapsed ? '展开菜单' : '收起菜单'}>
            {collapsed ? <PanelLeftOpen size={17} /> : <><PanelLeftClose size={17} /><span>收起菜单</span></>}
          </button>}
        </div>
      </aside>
      <div ref={workspaceRef} className="flex-1 min-w-0 flex flex-col">
        <header className="suite-topbar">
          <div className="flex items-center gap-3 min-w-0">
            {!desktop && <button ref={drawerButtonRef} type="button" className="btn-ghost btn-sm !px-2" aria-label="打开导航菜单" aria-expanded={drawer} onClick={() => setDrawer(true)}><Menu size={18} /></button>}
            <div className="suite-breadcrumb"><span>ERP</span><span aria-hidden="true">/</span><span className="hidden sm:inline">{current?.group || '工作空间'}</span><span aria-hidden="true" className="hidden sm:inline">/</span><strong>{current?.title || PRODUCT_NAME}</strong></div>
          </div>
          <div className="flex items-center gap-2 sm:gap-4">
            <button type="button" className="suite-function-search" data-testid="workspace-search-open" onClick={() => { setQuery(''); setSearchOpen(true) }} aria-label="查找功能与页面"><Search size={16} /><span className="hidden md:inline">查找功能与页面</span><kbd className="hidden lg:inline">⌘ / Ctrl K</kbd></button>
            <div className="relative" ref={userMenuRef}>
              <button type="button" className="suite-user-button" aria-haspopup="menu" aria-expanded={userMenu} onClick={() => setUserMenu((value) => !value)}>
                <span className="w-8 h-8 rounded-full bg-brand-50 text-brand-700 flex items-center justify-center font-semibold">{(user?.name || 'U').slice(0, 1)}</span>
                <span className="hidden sm:block text-left"><span className="block text-[13px] font-medium">{user?.name}</span><span className="block text-[11px] text-ink-600">{roleName}</span></span><ChevronDown size={14} />
              </button>
              {userMenu && <div role="menu" aria-label="账号操作" className="absolute right-0 top-12 w-48 rounded-lg border border-ink-200 bg-white shadow-soft py-1 z-50">
                <div className="px-3 py-2 text-xs text-ink-600 border-b border-ink-100">{user?.username}{accountSetName && ` · ${accountSetName}`}</div>
                <button type="button" role="menuitem" className="w-full text-left px-3 py-2.5 text-[13px] hover:bg-ink-50" onClick={() => { setUserMenu(false); setChangingPassword(true) }}>修改密码</button>
                <button type="button" role="menuitem" className="w-full text-left px-3 py-2.5 text-[13px] hover:bg-ink-50 flex items-center gap-2" disabled={loggingOut} onClick={async () => { setLoggingOut(true); try { await logout() } finally { setLoggingOut(false) } }}><LogOut size={14} />{loggingOut ? '正在退出…' : '退出全部会话'}</button>
              </div>}
            </div>
          </div>
        </header>
        <div className="suite-scope-bar">
          <div className="flex items-center gap-2 flex-wrap">
            {accountSetName && <span className="suite-scope-chip" data-testid="current-account-set">{accountSetName}</span>}
            {!loggingOut && <NavLink to="/login" className="link text-xs whitespace-nowrap">切换账套</NavLink>}
            <span className="text-xs text-ink-600">当前身份：{roleName}</span>
            {isDemo && <span className="tag bg-amber-50 text-amber-700">演示环境 · 虚构数据</span>}
          </div>
          <NavLink to="/system/my-scope" className="link text-xs whitespace-nowrap">我的数据范围 <span aria-hidden="true">→</span></NavLink>
        </div>
        {recent.length > 1 && <nav className="suite-recent-links" aria-label="最近使用"><span className="text-xs text-ink-600 shrink-0">最近使用</span>{recent.map((entry) => <NavLink key={entry.path} to={entry.path} end className="text-xs whitespace-nowrap" aria-label={`最近使用：${entry.title}`}>{entry.title}</NavLink>)}</nav>}
        <main id="erp-main-content" className="suite-content" tabIndex={-1}>
          {showRoleNotice && <div role="status" data-testid="role-inactive-banner" data-primary-role-inactive={user.primary_role_inactive ? '1' : '0'} className="mb-4 flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-[13px] text-amber-800">
            <div className="flex-1"><span data-testid="role-inactive-banner-text">{user.notice_message}</span><NavLink to="/system/my-scope" className="underline ml-2">查看我的数据范围</NavLink></div>
            <button type="button" className="underline shrink-0" data-testid="role-inactive-banner-dismiss" onClick={() => setDismissedNotice(inactiveKey)}>关闭提示</button>
          </div>}
          <CapabilityStatus />
          <Outlet />
          {changingPassword && <ChangePasswordDialog onClose={() => setChangingPassword(false)} />}
        </main>
      </div>
      <Modal open={searchOpen} title="查找功能与页面" onClose={() => setSearchOpen(false)} width={640}>
        <p className="text-[13px] text-ink-600 mb-4">按业务名称查找，直接进入当前身份可使用的功能。</p>
        <div className="relative mb-4"><Search size={17} className="absolute left-3 top-3 text-ink-500" /><input ref={searchInputRef} className="input !pl-10" aria-label="搜索功能" placeholder="搜索采购、库存、应收、审批…" value={query} onChange={(event) => setQuery(event.target.value)} /></div>
        <div className="max-h-[48vh] overflow-y-auto" aria-label="功能搜索结果">
          {!results.length && <div role="status" className="py-10 text-center text-sm text-ink-600">未找到可用功能，请换个关键词。</div>}
          {results.map((entry) => <button type="button" key={entry.key} className="w-full flex items-center justify-between text-left px-3 py-3 rounded-lg hover:bg-brand-50 focus-visible:bg-brand-50" onClick={() => { setSearchOpen(false); navigate(entry.path) }}><span><span className="block text-[13px] font-medium text-ink-900">{entry.title}</span><span className="text-xs text-ink-600">{entry.group}</span></span><ArrowUpRight size={15} className="text-ink-500" /></button>)}
        </div>
      </Modal>
    </div>
  )
}
