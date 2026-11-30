/**
 * ============================================================================
 * 文件标识：server/lib/purchase-reconciliation.js ｜ 采购对账
 * ============================================================================
 * 【职责】按供应商、仓库、业务日期或来源单号核对，保留确认时的明细快照。
 */

import { addDays } from './dates.js'
import { nextDocNo } from './docno.js'
import { PurchaseError, purchaseScopeSql } from './purchase.js'

const TABLE = 'purchase_reconciliations'
const MAX_DOCUMENTS = 5000
const QTY_SCALE = 10000
const AMOUNT_SCALE = 100
const MAX_QTY = 100000000
const MAX_AMOUNT = 10000000000
const STATUS = new Set(['draft', 'difference', 'confirmed'])
const SOURCE_TYPES = new Set(['receipt', 'return'])
const MATCH_MODES = new Set(['document', 'daily'])

const invalid = (message) => new PurchaseError(message, { code: 'PURCHASE_RECON_INPUT_INVALID' })
const missing = (message) => new PurchaseError(message, { code: 'DOC_NOT_FOUND', httpStatus: 404 })
const conflict = (code, message) => new PurchaseError(message, { code, httpStatus: 409 })

function positiveInteger(value, field) {
  const number = typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value)) ? Number(value) : NaN
  if (!Number.isSafeInteger(number) || number < 1) throw invalid(`请输入有效的${field}`)
  return number
}

function date(value, field) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1900-01-01' || value > '9998-12-31') {
    throw invalid(`请输入有效的${field}（YYYY-MM-DD）`)
  }
  const timestamp = new Date(`${value}T00:00:00Z`)
  if (!Number.isFinite(timestamp.getTime()) || timestamp.toISOString().slice(0, 10) !== value) {
    throw invalid(`请输入有效的${field}`)
  }
  return value
}

function optionalText(value, field, maxLength) {
  if (value == null) return null
  if (typeof value !== 'string' || value.trim().length > maxLength) throw invalid(`${field}最多 ${maxLength} 字`)
  return value.trim() || null
}

function declaredDecimal(value, field, decimals, max, signed) {
  const raw = typeof value === 'number' || typeof value === 'string' ? String(value).trim() : ''
  const valid = (signed ? /^-?\d+(?:\.(\d+))?$/ : /^\d+(?:\.(\d+))?$/).exec(raw)
  const number = Number(raw)
  if (!valid || (valid[1]?.length ?? 0) > decimals || !Number.isFinite(number) || Math.abs(number) > max) {
    throw invalid(`${field}须为${signed ? `绝对值不超过 ${max} 的` : `不超过 ${max} 的非负`}数字，最多 ${decimals} 位小数`)
  }
  return number || 0
}

function scopedWarehouse(db, scope, id) {
  const warehouse = db.prepare(`SELECT id,name FROM warehouses w WHERE w.id=? AND ${scope.org}`).get(id, ...scope.params)
  if (!warehouse) throw missing('仓库不存在')
  return warehouse
}

function readSelection(db, input, orgScope) {
  const warehouse_id = positiveInteger(input.warehouse_id, '仓库')
  const supplier_id = positiveInteger(input.supplier_id, '供应商')
  const period_start = date(input.period_start, '开始日期')
  const period_end = date(input.period_end, '结束日期')
  const match_mode = input.match_mode ?? 'document'
  if (period_start > period_end) throw invalid('结束日期不能早于开始日期')
  if (!MATCH_MODES.has(match_mode)) throw invalid('对账方式无效')
  scopedWarehouse(db, purchaseScopeSql(orgScope, 'w'), warehouse_id)
  if (!db.prepare('SELECT 1 FROM suppliers WHERE id=?').get(supplier_id)) throw missing('供应商不存在')
  return { warehouse_id, supplier_id, period_start, period_end, match_mode }
}

const lineKey = ({ source_type, doc_no }) => `${source_type}:${doc_no}`

function normalizeDeclaration(selection, supplierLines = []) {
  if (!Array.isArray(supplierLines) || supplierLines.length > MAX_DOCUMENTS) {
    throw invalid(`供应商明细须为列表，每张对账单最多录入 ${MAX_DOCUMENTS} 条`)
  }
  const declaration = new Map()
  const daily = selection.match_mode === 'daily'
  for (const line of supplierLines) {
    if (!line || !(daily ? line.source_type === 'daily' : SOURCE_TYPES.has(line.source_type))) {
      throw invalid(daily ? '按日对账须录入每日净额' : '供应商明细须选择收货或退货类型')
    }
    const label = daily ? '供应商账单日期' : '来源单号'
    const doc_no = optionalText(line.doc_no, label, 120)
    if (!doc_no) throw invalid(`供应商明细须填写${label}`)
    if (daily) {
      date(doc_no, '供应商账单日期')
      if (doc_no < selection.period_start || doc_no > selection.period_end) throw invalid('供应商账单日期须在对账期间内')
    }
    const record = {
      source_type: line.source_type,
      doc_no,
      qty: daily && line.qty == null ? null : declaredDecimal(line.qty, '供应商数量', 4, MAX_QTY, daily),
      amount: declaredDecimal(line.amount, '供应商金额', 2, MAX_AMOUNT, daily)
    }
    const key = lineKey(record)
    if (declaration.has(key)) throw invalid(daily ? '每日只能录入一笔净额，请先汇总该日账单明细' : '同一来源类型和单号只能录入一次，请先汇总该单据的明细')
    declaration.set(key, record)
  }
  return declaration
}

function sourceLines(db, selection) {
  const dates = [selection.period_start, addDays(selection.period_end, 1)]
  const range = [selection.supplier_id, selection.warehouse_id, ...dates]
  const lines = db.prepare(`
    SELECT 'receipt' AS source_type, r.id AS source_id, r.doc_no, r.receipt_date AS business_date,
           po.doc_no AS order_no, r.total_qty AS system_qty, r.total_amount AS system_amount
      FROM purchase_receipts r LEFT JOIN purchase_orders po ON po.id=r.order_id AND po.supplier_id=r.supplier_id
       AND CASE WHEN po.fulfill_type='direct' AND po.target_warehouse_id > 0 THEN po.target_warehouse_id ELSE po.warehouse_id END = r.warehouse_id
     WHERE r.supplier_id=? AND r.warehouse_id=? AND r.receipt_date>=? AND r.receipt_date<?
       AND r.status IN ('received','checked','inspected','closed')
    UNION ALL
    SELECT 'return', r.id, r.doc_no, r.return_date, NULL, r.total_qty, r.total_amount
      FROM purchase_returns r
     WHERE r.supplier_id=? AND r.warehouse_id=? AND r.return_date>=? AND r.return_date<? AND r.status IN ('confirmed','completed')
     ORDER BY business_date, source_type, doc_no LIMIT ?
  `).all(...range, ...range, MAX_DOCUMENTS + 1)
  if (lines.length > MAX_DOCUMENTS) throw invalid(`所选期间超过 ${MAX_DOCUMENTS} 张来源单，请缩短日期范围`)
  const documents = lines.map((line) => {
    const qty = Number(line.system_qty ?? 0)
    const amount = Number(line.system_amount ?? 0)
    if (!Number.isFinite(qty) || qty < 0 || qty > MAX_QTY || !Number.isFinite(amount) || amount < 0 || amount > MAX_AMOUNT) {
      throw conflict('PURCHASE_RECON_SOURCE_INVALID', '来源单含无效数量或金额，请先检查 ERP 单据')
    }
    return { ...line, system_qty: Math.round(qty * QTY_SCALE) / QTY_SCALE, system_amount: Math.round(amount * AMOUNT_SCALE) / AMOUNT_SCALE }
  })
  if (selection.match_mode !== 'daily') return documents

  const byDay = new Map()
  for (const document of documents) {
    const day = document.business_date.slice(0, 10)
    if (!byDay.has(day)) byDay.set(day, [])
    byDay.get(day).push(document)
  }
  return [...byDay.entries()].map(([business_date, source_docs]) => ({
    source_type: 'daily', source_id: null, doc_no: business_date, business_date, order_no: null, source_docs,
    ...totalsOf(source_docs, false)
  }))
}

function totalsOf(lines, includeSupplier = true) {
  const totals = { system_qty: 0, system_amount: 0, supplier_qty: 0, supplier_amount: 0 }
  for (const line of lines) {
    // 逐单取整再合计，退货使用有向金额。相抵的差异仍由逐单状态拦住确认。
    const sign = line.source_type === 'return' ? -1 : 1
    for (const side of ['system', 'supplier']) {
      totals[`${side}_qty`] += sign * Math.round((line[`${side}_qty`] ?? 0) * QTY_SCALE)
      totals[`${side}_amount`] += sign * Math.round((line[`${side}_amount`] ?? 0) * AMOUNT_SCALE)
    }
  }
  const system = { system_qty: totals.system_qty / QTY_SCALE, system_amount: totals.system_amount / AMOUNT_SCALE }
  if (!includeSupplier) return system
  const quantityKnown = !lines.some((line) => line.supplier_amount !== null && line.supplier_qty === null)
  return {
    ...system,
    supplier_qty: quantityKnown ? totals.supplier_qty / QTY_SCALE : null,
    supplier_amount: totals.supplier_amount / AMOUNT_SCALE,
    diff_qty: quantityKnown ? (totals.system_qty - totals.supplier_qty) / QTY_SCALE : null,
    diff_amount: (totals.system_amount - totals.supplier_amount) / AMOUNT_SCALE
  }
}

function reconcile(selection, sources, declaration) {
  const lines = sources.map((line) => {
    const supplier = declaration.get(lineKey(line))
    const diff_qty = supplier?.qty === null ? null : (Math.round(line.system_qty * QTY_SCALE) - Math.round((supplier?.qty ?? 0) * QTY_SCALE)) / QTY_SCALE
    const diff_amount = (Math.round(line.system_amount * AMOUNT_SCALE) - Math.round((supplier?.amount ?? 0) * AMOUNT_SCALE)) / AMOUNT_SCALE
    return {
      ...line, supplier_qty: supplier?.qty ?? null, supplier_amount: supplier?.amount ?? null, diff_qty, diff_amount,
      status: !supplier ? 'system_only' : (diff_qty === 0 || diff_qty === null) && diff_amount === 0 ? 'matched' : 'different'
    }
  })
  const sourceKeys = new Set(sources.map(lineKey))
  const extras = [...declaration].filter(([key]) => !sourceKeys.has(key))
  for (const [, supplier] of extras) {
    lines.push({
      source_type: supplier.source_type, source_id: null, doc_no: supplier.doc_no,
      business_date: selection.match_mode === 'daily' ? supplier.doc_no : null, order_no: null,
      system_qty: null, system_amount: null, supplier_qty: supplier.qty, supplier_amount: supplier.amount,
      diff_qty: supplier.qty === null ? null : (-supplier.qty || 0), diff_amount: -supplier.amount || 0,
      status: 'supplier_only'
    })
  }
  const status = declaration.size && lines.some((line) => line.status !== 'matched') ? 'difference' : 'draft'
  return { status, lines, totals: totalsOf(lines) }
}

export function reconciliationOptions(db, orgScope) {
  const scope = purchaseScopeSql(orgScope, 'w')
  const warehouses = db.prepare(`SELECT id,code,name FROM warehouses w WHERE ${scope.org} ORDER BY code`).all(...scope.params)
  const suppliers = warehouses.length ? db.prepare('SELECT id,code,name FROM suppliers ORDER BY code').all() : []
  return { suppliers, warehouses }
}

export function previewReconciliation(db, input, orgScope) {
  const selection = readSelection(db, input, orgScope)
  const lines = sourceLines(db, selection)
  return { ...selection, lines, totals: totalsOf(lines, false) }
}

const columns = `r.id,r.doc_no,r.supplier_id,s.code AS supplier_code,s.name AS supplier_name,
  r.warehouse_id,w.code AS warehouse_code,w.name AS warehouse_name,r.period_start,r.period_end,r.match_mode,r.supplier_reference,
  r.remark,r.status,r.revision,r.totals_json,r.created_by,r.created_at,r.updated_at,r.confirmed_by,r.confirmed_at`
const from = `${TABLE} r JOIN warehouses w ON w.id=r.warehouse_id JOIN suppliers s ON s.id=r.supplier_id`

function present({ totals_json, lines_json, ...row }) {
  return { ...row, totals: JSON.parse(totals_json), ...(lines_json === undefined ? {} : { lines: JSON.parse(lines_json) }) }
}

export function listReconciliations(db, filters, orgScope, { pageSize, offset }) {
  const scope = purchaseScopeSql(orgScope, 'w')
  const terms = [scope.org]
  const args = [...scope.params]
  for (const [field, label] of [['supplier_id', '供应商'], ['warehouse_id', '仓库']]) {
    if (filters[field] === undefined) continue
    terms.push(`r.${field}=?`)
    args.push(positiveInteger(filters[field], label))
  }
  if (filters.status !== undefined) {
    if (!STATUS.has(filters.status)) throw invalid('状态无效')
    terms.push('r.status=?')
    args.push(filters.status)
  }
  const where = terms.join(' AND ')
  const rows = db.prepare(`SELECT ${columns} FROM ${from} WHERE ${where} ORDER BY r.id DESC LIMIT ? OFFSET ?`)
    .all(...args, pageSize, offset).map(present)
  const total = db.prepare(`SELECT COUNT(*) AS total FROM ${from} WHERE ${where}`).get(...args).total
  return { rows, total }
}

export function getReconciliation(db, id, orgScope) {
  const scope = purchaseScopeSql(orgScope, 'w')
  const row = db.prepare(`SELECT ${columns},r.lines_json FROM ${from} WHERE r.id=? AND ${scope.org}`)
    .get(positiveInteger(id, '对账单编号'), ...scope.params)
  if (!row) throw missing('采购对账单不存在')
  return present(row)
}

function comparison(db, selection, input) {
  const declaration = normalizeDeclaration(selection, input.supplier_lines)
  const result = reconcile(selection, sourceLines(db, selection), declaration)
  return {
    supplier_reference: optionalText(input.supplier_reference, '供应商账单编号', 120),
    remark: optionalText(input.remark, '备注', 1000),
    status: result.status,
    totals_json: JSON.stringify(result.totals),
    lines_json: JSON.stringify(result.lines)
  }
}

// 写入由 HTTP 入口在同一事务内包住，业务状态及审计一并提交。
export function createReconciliation(db, input, orgScope, actorId) {
  const selection = readSelection(db, input, orgScope)
  const duplicate = db.prepare(`SELECT 1 FROM ${TABLE}
    WHERE supplier_id=@supplier_id AND warehouse_id=@warehouse_id AND period_start=@period_start AND period_end=@period_end`).get(selection)
  if (duplicate) throw conflict('PURCHASE_RECON_EXISTS', '该供应商、仓库和期间已有对账单，请打开原单继续处理')
  const values = comparison(db, selection, input)
  const doc_no = nextDocNo(db, 'PRC', TABLE)
  const result = db.prepare(`INSERT INTO ${TABLE}
    (doc_no,supplier_id,warehouse_id,period_start,period_end,match_mode,supplier_reference,remark,status,totals_json,lines_json,created_by)
    VALUES (@doc_no,@supplier_id,@warehouse_id,@period_start,@period_end,@match_mode,@supplier_reference,@remark,@status,@totals_json,@lines_json,@created_by)`)
    .run({ ...selection, ...values, doc_no, created_by: actorId })
  return getReconciliation(db, Number(result.lastInsertRowid), orgScope)
}

function assertCurrent(row, revision) {
  if (row.revision !== revision) throw conflict('PURCHASE_RECON_STALE', '对账单已更新，请重新打开后再操作')
  if (row.status === 'confirmed') throw conflict('PURCHASE_RECON_CONFIRMED', '该对账单已确认，确认快照无法编辑')
}

export function updateReconciliation(db, id, input, orgScope) {
  const row = getReconciliation(db, id, orgScope)
  const revision = positiveInteger(input.revision, '对账版本')
  assertCurrent(row, revision)
  const values = comparison(db, row, input)
  db.prepare(`UPDATE ${TABLE} SET supplier_reference=@supplier_reference, remark=@remark,
    status=@status, totals_json=@totals_json, lines_json=@lines_json, revision=revision+1,
    updated_at=datetime('now','localtime') WHERE id=@id`).run({ ...values, id: row.id })
  return getReconciliation(db, row.id, orgScope)
}

export function confirmReconciliation(db, id, revisionValue, orgScope, actorId) {
  const row = getReconciliation(db, id, orgScope)
  const revision = positiveInteger(revisionValue, '对账版本')
  if (row.status === 'confirmed' && [row.revision, row.revision - 1].includes(revision)) return { row, changed: false }
  assertCurrent(row, revision)
  if (!row.lines.length || row.lines.some((line) => line.status !== 'matched')) {
    throw conflict('PURCHASE_RECON_NOT_MATCHED', '请核对并解决全部逐单差异后再确认')
  }
  const freshSources = sourceLines(db, row)
  const declarations = new Map(row.lines.map((line) => [lineKey(line), { qty: line.supplier_qty, amount: line.supplier_amount }]))
  if (JSON.stringify(reconcile(row, freshSources, declarations).lines) !== JSON.stringify(row.lines)) {
    throw conflict('PURCHASE_RECON_SOURCE_CHANGED', 'ERP 来源单已变化，请刷新并重新核对')
  }
  const overlap = db.prepare(`SELECT 1 FROM ${TABLE} WHERE supplier_id=? AND warehouse_id=? AND status='confirmed'
    AND period_start<=? AND period_end>=? AND id<>? LIMIT 1`)
    .get(row.supplier_id, row.warehouse_id, row.period_end, row.period_start, row.id)
  if (overlap) throw conflict('PURCHASE_RECON_PERIOD_OVERLAP', '该供应商和仓库已有已确认的重叠对账期间')
  db.prepare(`UPDATE ${TABLE} SET status='confirmed', confirmed_by=?, confirmed_at=datetime('now','localtime'),
    revision=revision+1, updated_at=datetime('now','localtime') WHERE id=?`).run(actorId, row.id)
  return { row: getReconciliation(db, row.id, orgScope), changed: true }
}
