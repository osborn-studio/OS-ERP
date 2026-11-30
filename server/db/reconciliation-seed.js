/**
 * ============================================================================
 * 文件标识：server/db/reconciliation-seed.js ｜ 从演示收退货生成采购对账样例
 * 依赖业务单据、组织树与角色就绪，随新演示库生成。账单明细均为合成数据。
 * ============================================================================
 */
import { auditStrictRow } from '../lib/audit-trail.js'
import { addDays } from '../lib/dates.js'
import { purchaseScopeSql } from '../lib/purchase.js'
import { confirmReconciliation, createReconciliation, previewReconciliation } from '../lib/purchase-reconciliation.js'
import { hasPerm, permContext, resolveOrgScope } from '../middleware/auth.js'
import { runtimeMode } from '../runtime.js'
import { requireDemoDatabase } from './runtime-policy.js'

const SCENARIOS = {
  food: {
    mode: 'daily', warehouses: ['kitchen', 'store'], reference: 'FD', days: 10,
    confirmed: '按日核对收货减退货净额，供应商账单与 ERP 一致。',
    difference: '供应商日报净额有差异，需复核门店收货与退货日期。',
    draft: '已提取本期收退货记录，等供应商发送日汇总账单。'
  },
  cosmetic: {
    mode: 'document', warehouses: ['central', 'ecom'], reference: 'BE', days: 14,
    confirmed: '逐单核对仓库收退货记录，供应商账单数量与金额均一致。',
    difference: '供应商账单存在金额差异和未对应的收货单，待仓库与供应商复核。',
    draft: '本期收退货已汇总，待供应商提供出货与退货明细。'
  }
}

function actorFor(db, role, permission) {
  const user = db.prepare(`SELECT id AS uid, role, name FROM users
    WHERE role=? AND status='active' ORDER BY id LIMIT 1`).get(role)
  if (!user || !hasPerm(permContext(db, user), permission)) {
    throw new Error(`采购对账种子缺少有 ${permission} 权限的 ${role} 岗位`)
  }
  return { ...user, scope: resolveOrgScope(db, user) }
}

function sourceWindows(db, scenario, creator, reviewer) {
  const creatorScope = purchaseScopeSql(creator.scope, 'w')
  const reviewerScope = purchaseScopeSql(reviewer.scope, 'w')
  // 只用收退货日期作为候选，单据状态和纳入范围由实际预览判定。
  const dates = db.prepare(`
    WITH activity AS (
      SELECT supplier_id, warehouse_id, substr(receipt_date,1,10) AS period_end FROM purchase_receipts
      UNION
      SELECT supplier_id, warehouse_id, substr(return_date,1,10) FROM purchase_returns
    )
    SELECT a.supplier_id, a.warehouse_id, a.period_end FROM activity a JOIN warehouses w ON w.id=a.warehouse_id
     WHERE w.status='active' AND ${creatorScope.org} AND ${reviewerScope.org}
     ORDER BY CASE WHEN w.type IN (?,?) THEN 0 ELSE 1 END, a.period_end DESC, w.code, a.supplier_id
  `).all(...creatorScope.params, ...reviewerScope.params, ...scenario.warehouses)

  return dates.map((row) => {
    const preview = previewReconciliation(db, {
      ...row, period_start: addDays(row.period_end, 1 - scenario.days), match_mode: scenario.mode
    }, creator.scope)
    const documents = preview.lines.flatMap((line) => line.source_docs ?? [line])
    return { preview, documents }
  }).filter(({ documents }) => documents.some((line) => line.source_type === 'receipt'))
}

function supplierDeclaration({ lines, match_mode, period_start, period_end }) {
  const daily = match_mode === 'daily'
  const matched = lines.map((line) => ({
    source_type: line.source_type,
    doc_no: line.doc_no,
    qty: daily ? null : line.system_qty,
    amount: line.system_amount
  }))

  // 保留一笔金额差异。来源充足时漏报一笔，再加入一笔尚未有 ERP 来源的供应商记录。
  const first = matched[0]
  const differences = [
    { ...first, amount: Math.round(first.amount * 100 + 860) / 100 },
    ...matched.slice(2)
  ]
  if (daily) {
    const days = new Set(matched.map((line) => line.doc_no))
    for (let day = period_start; day <= period_end; day = addDays(day, 1)) {
      if (days.has(day)) continue
      differences.push({ source_type: 'daily', doc_no: day, qty: null, amount: 128.5 })
      break
    }
  } else {
    differences.push({ source_type: 'receipt', doc_no: 'DEMO-DELIVERY-PENDING-01', qty: 12, amount: 288 })
  }
  return { matched, differences }
}

function pickExample(windows, used, prefer) {
  const pairOf = ({ preview }) => `${preview.supplier_id}/${preview.warehouse_id}`
  const available = windows.filter((window) => !used.has(pairOf(window)))
  const sample = available.find(prefer) ?? available[0]
  if (!sample) throw new Error('采购对账种子需要三组不同的供应商与仓库收货记录')
  used.add(pairOf(sample))
  return sample.preview
}

function recordAudit(db, row, actor, action) {
  auditStrictRow(db, {
    userId: actor.uid, userName: actor.name, action, module: 'purchase', entity: 'purchase_reconciliations',
    entityId: String(row.id), detail: { doc_no: row.doc_no, status: row.status, revision: row.revision }
  })
}

export function seedReconciliations(db, industry) {
  requireDemoDatabase(db)
  if (runtimeMode() !== 'demo' || !Object.hasOwn(SCENARIOS, industry)) return []
  const scenario = SCENARIOS[industry]

  return db.transaction(() => {
    if (db.prepare('SELECT 1 FROM purchase_reconciliations LIMIT 1').get()) return []

    const creator = actorFor(db, 'purchase', 'purchase.settle.edit')
    const reviewer = actorFor(db, 'finance', 'purchase.settle.audit')
    const windows = sourceWindows(db, scenario, creator, reviewer)
    const used = new Set()
    const confirmed = pickExample(windows, used, ({ documents }) => documents.some((line) => line.source_type === 'return'))
    const difference = pickExample(windows, used, ({ preview }) => preview.lines.length > 1)
    const draft = pickExample(windows, used, () => true)

    return Object.entries({ confirmed, difference, draft }).map(([status, preview], index) => {
      const { matched, differences } = supplierDeclaration(preview)
      const supplierLines = { confirmed: matched, difference: differences, draft: [] }
      const row = createReconciliation(db, {
        ...preview,
        supplier_lines: supplierLines[status],
        supplier_reference: supplierLines[status].length ? `DEMO-${scenario.reference}-${preview.period_end}-${index + 1}` : null,
        remark: scenario[status]
      }, creator.scope, creator.uid)
      recordAudit(db, row, creator, 'CREATE')
      if (status !== 'confirmed') return row

      const { row: confirmedRow } = confirmReconciliation(db, row.id, row.revision, reviewer.scope, reviewer.uid)
      recordAudit(db, confirmedRow, reviewer, 'CONFIRM')
      return confirmedRow
    })
  }).immediate()
}
