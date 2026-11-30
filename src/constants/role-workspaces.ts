/**
 * ============================================================================
 * 文件标识：src/constants/role-workspaces.ts ｜ 岗位首页与常用业务入口
 * ============================================================================
 * 【职责】按岗位组织常用入口，并用后端返回的生效权限和数据范围过滤。
 */
export type WorkspaceAccount = {
  role: string
  permissions?: string[]
  primary_role_inactive?: boolean
  store_id?: number | null
  dealer_id?: number | null
  orgScope?: { scope?: string; dealerId?: number | null }
}

type Task = { title: string; description: string; permissions: string[]; global?: boolean; adminOnly?: boolean }
const PURCHASE_READ = ['purchase.order.view', 'purchase.inbound', 'purchase.return']
const STOCK_READ = ['inventory.stock.view', 'inventory.stock.query']
const ORDERS_READ = ['order.view', 'order.place', 'order.statement.view']

export const WORKSPACE_TASKS: Record<string, Task> = {
  '/system/users': { title: '用户与组织', description: '维护用户、组织归属和数据范围', permissions: [], adminOnly: true },
  '/system/roles': { title: '角色与权限', description: '配置岗位权限，查看角色能使用的菜单', permissions: [], adminOnly: true },
  '/system/audit-logs': { title: '审计日志', description: '查看操作记录和变更历史', permissions: [], adminOnly: true },
  '/system/approval': { title: '审批中心', description: '查阅或处理分派给当前账号的审批', permissions: ['system:approval:view', 'system:approval:decide', 'system:approval:manage'] },
  '/purchase/workbench': { title: '采购进度与待办', description: '跟进请购、采购和到货', permissions: PURCHASE_READ },
  '/purchase/orders': { title: '采购订单', description: '查询采购订单和到货进度', permissions: PURCHASE_READ },
  '/purchase/receipts': { title: '采购收货', description: '查看到货和入库明细', permissions: PURCHASE_READ },
  '/purchase/reconciliations': { title: '采购对账', description: '核对供应商账单与 ERP 收退货，跟踪差异', permissions: [...PURCHASE_READ, 'purchase.settle.view', 'purchase.settle.edit', 'purchase.settle.audit'] },
  '/purchase/payables': { title: '应付台账', description: '跟踪供应商结算和未结清金额', permissions: PURCHASE_READ },
  '/inventory/stocks': { title: '库存查询', description: '查看当前范围内的仓库、批次和可用量', permissions: STOCK_READ },
  '/inventory/alerts': { title: '库存与效期预警', description: '排查低库存、缺货及临期批次', permissions: STOCK_READ },
  '/inventory/availability': { title: '可用量报表', description: '查看库存、占用和可承诺数量', permissions: STOCK_READ },
  '/inventory/transfers': { title: '库存调拨', description: '跟进调出、在途和调入', permissions: ['inventory.transfer'] },
  '/inventory/checks': { title: '库存盘点', description: '核对实存并跟进盘点差异', permissions: ['inventory.check'] },
  '/quality/qc': { title: '质量检验', description: '跟进报检、检验和不合格品处理', permissions: ['quality.inspect.view'] },
  '/manufacture': { title: '生产计划与执行', description: '查看物料清单、生产和完工进度', permissions: ['produce.bom.view'] },
  '/sales/orders': { title: '销售订单', description: '跟进下单、发货和退货进度', permissions: ['sales.order.view'] },
  '/sales/quotes': { title: '销售报价', description: '查询报价、审核和转单状态', permissions: ['sales.quote.view'] },
  '/sales/deliveries': { title: '销售发货', description: '跟进销售出库和客户交付', permissions: ['sales.order.view', 'sales.delivery'] },
  '/order-center': { title: '订货中心', description: '跟进订货、收货和对账', permissions: ORDERS_READ },
  '/finance/receivables': { title: '应收与收款核销', description: '跟进应收账龄和收款核销', permissions: ['finance.receipt.view'] },
  '/finance/accounting': { title: '财务中心', description: '查看会计凭证和试算平衡', permissions: ['finance.subject.view', 'finance.voucher.view'], global: true },
  '/finance/reports': { title: '财务报表', description: '查看资产负债表、利润表和现金流量表', permissions: ['finance.report.view'] }
}

const ROLE_HOME: Record<string, { title: string; main: string[]; food?: string[] }> = {
  admin: { title: '系统管理工作台', main: ['/system/users', '/system/roles', '/system/audit-logs', '/system/approval', '/purchase/reconciliations'] },
  boss: { title: '经营管理工作台', main: ['/finance/reports', '/sales/orders', '/purchase/workbench', '/inventory/alerts'] },
  scm: { title: '供应链工作台', main: ['/purchase/workbench', '/purchase/reconciliations', '/inventory/availability', '/quality/qc', '/manufacture'], food: ['/purchase/workbench', '/order-center', '/inventory/alerts', '/purchase/reconciliations', '/quality/qc', '/manufacture'] },
  purchase: { title: '采购工作台', main: ['/purchase/orders', '/purchase/reconciliations', '/purchase/receipts', '/purchase/workbench'] },
  sales: { title: '销售工作台', main: ['/sales/quotes', '/sales/orders', '/sales/deliveries', '/order-center'], food: ['/sales/orders', '/sales/deliveries', '/sales/quotes'] },
  warehouse: { title: '仓储工作台', main: ['/purchase/receipts', '/inventory/stocks', '/inventory/transfers', '/inventory/checks'], food: ['/purchase/receipts', '/inventory/alerts', '/inventory/transfers', '/inventory/checks'] },
  finance: { title: '财务工作台', main: ['/purchase/reconciliations', '/purchase/payables', '/finance/receivables', '/finance/accounting', '/finance/reports'] },
  viewer: { title: '业务查询工作台', main: ['/inventory/stocks', '/purchase/orders', '/sales/orders'] }
}

export function canOpenWorkspaceTask(path: string, account: WorkspaceAccount): boolean {
  const task = WORKSPACE_TASKS[path]
  if (!task) return true
  if (account.role === 'admin') return !task.global || account.orgScope?.scope === 'all'
  if (account.role === 'store' || account.role === 'dealer') {
    const bound = account.role === 'store' ? account.store_id : account.orgScope?.dealerId ?? account.dealer_id
    return path === '/order-center' && !!bound && !account.primary_role_inactive && task.permissions.some(permission => account.permissions?.includes(permission))
  }
  if (task.adminOnly || (task.global && account.orgScope?.scope !== 'all')) return false
  if (!account.orgScope?.scope || account.orgScope.scope === 'none') return false
  return task.permissions.some(permission => account.permissions?.includes(permission))
}

export function roleWorkspace(account: WorkspaceAccount, industry: string) {
  const profile = account.primary_role_inactive ? undefined : ROLE_HOME[account.role]
  if (account.role === 'store' || account.role === 'dealer') return { title: '岗位工作台', tasks: [] }
  const candidates = (industry === 'food' && profile?.food) || profile?.main || Object.keys(WORKSPACE_TASKS)
  const tasks = candidates.filter(path => canOpenWorkspaceTask(path, account))
  return {
    title: profile?.title || '岗位工作台',
    tasks: tasks.map(path => ({ path, ...WORKSPACE_TASKS[path] }))
  }
}
