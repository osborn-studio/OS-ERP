/**
 * ============================================================================
 * 文件标识：src/pages/purchase/Reconciliations.tsx ｜ 采购对账
 * ============================================================================
 * 【职责】核对供应商账单与 ERP 收退货单据，保留差异并确认对账。
 * 【入口】/purchase/reconciliations
 * 【主要接口】/purchase/reconciliations、/purchase/reconciliations/options、/purchase/reconciliations/preview
 */
import { useRef, useState, type FormEvent } from 'react'
import { FileCheck2, Plus, RefreshCw } from 'lucide-react'
import api from '../../api/client'
import { Card, Field, Modal, Pagination, SectionTitle, StatCard, Status, Table, fmtMoney, toast, useFetch } from '../../components/ui'

type SourceType = 'receipt' | 'return' | 'daily'
type MatchMode = 'document' | 'daily'
type MatchStatus = 'matched' | 'system_only' | 'supplier_only' | 'different'
type RecordStatus = 'draft' | 'difference' | 'confirmed'
type Scope = { supplier_id: number; warehouse_id: number; period_start: string; period_end: string; match_mode: MatchMode }
type Option = { id: number; code: string; name: string }
type Options = { suppliers: Option[]; warehouses: Option[]; can_edit: boolean; can_confirm: boolean }
type SourceLine = {
  source_type: SourceType
  doc_no: string
  business_date: string | null
  order_no: string | null
  system_qty: number | null
  system_amount: number | null
  source_docs?: SourceLine[]
}
type MatchedLine = SourceLine & {
  supplier_qty: number | null
  supplier_amount: number | null
  diff_qty: number | null
  diff_amount: number
  status: MatchStatus
}
type Preview = Scope & { lines: SourceLine[]; totals: { system_amount: number; system_qty: number } }
type Reconciliation = Scope & {
  id: number
  doc_no: string
  supplier_name: string
  warehouse_name: string
  supplier_reference: string | null
  remark: string | null
  status: RecordStatus
  revision: number
  confirmed_at: string | null
  totals: { system_amount: number; supplier_amount: number; diff_amount: number }
  lines: MatchedLine[]
}
type BillFields = { source_type: SourceType; doc_no: string; qty: string; amount: string }
type BillRow = BillFields & { key: number }

const TYPE_LABEL = { receipt: '入库', return: '退货', daily: '日净额' } as const
const MODE_LABEL = { document: '按单据', daily: '按日净额' } as const
const RECORD_STATUS: Record<RecordStatus, { text: string; tone: string }> = {
  draft: { text: '草稿', tone: 'draft' },
  difference: { text: '有差异', tone: 'warning' },
  confirmed: { text: '已确认', tone: 'success' }
}
const MATCH_STATUS: Record<MatchStatus, { text: string; tone: string }> = {
  matched: { text: '一致', tone: 'success' },
  system_only: { text: '仅 ERP 有', tone: 'warning' },
  supplier_only: { text: '仅供应商有', tone: 'warning' },
  different: { text: '数量或金额不同', tone: 'danger' }
}

const money = (amount: number | null | undefined) => amount == null ? '—' : `¥${fmtMoney(amount)}`
const quantity = (qty: number | null | undefined) => qty == null ? '—' : qty.toLocaleString('zh-CN', { maximumFractionDigits: 6 })

function parsePastedRows(text: string, daily: boolean): BillFields[] {
  return text.trim().split(/\r?\n/).filter(row => row.trim()).flatMap<BillFields>((row, index) => {
    const columns = row.split('\t').map(value => value.trim())
    const decimal = /^-?\d+(?:\.\d+)?$/
    if (daily) {
      const [day, amount, qty = '', extra] = columns
      if (index === 0 && (day === '日期' || day === '业务日期')) return []
      const date = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(day)
      if (!date || !decimal.test(amount || '') || (qty && !decimal.test(qty)) || extra !== undefined) {
        throw new Error(`第 ${index + 1} 行请填写日期、净额和可选的数量。`)
      }
      const [, year, month, dayOfMonth] = date
      return [{ source_type: 'daily', doc_no: `${year}-${month.padStart(2, '0')}-${dayOfMonth.padStart(2, '0')}`, amount, qty }]
    }
    const [type, docNo, qty, amount, extra] = columns
    if (index === 0 && type === '类型' && docNo === '单据号') return []
    const source: SourceType | undefined = type === '入库' ? 'receipt' : type === '退货' ? 'return' : undefined
    if (!source || !docNo || !qty || !amount || extra !== undefined || !decimal.test(qty) || !decimal.test(amount)) {
      throw new Error(`第 ${index + 1} 行应为四列：类型、单据号、数量、金额。`)
    }
    const values = [Number(qty), Number(amount)]
    if (values.some(value => !Number.isFinite(value) || (source === 'receipt' && value < 0))) {
      throw new Error(`第 ${index + 1} 行数量或金额无效。`)
    }
    return [{ source_type: source, doc_no: docNo, qty: String(Math.abs(values[0])), amount: String(Math.abs(values[1])) }]
  })
}

export default function Reconciliations() {
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(1)
  const [selection, setSelection] = useState<number | 'new' | null>(null)
  const [busy, setBusy] = useState(false)
  const options = useFetch<Options>('/purchase/reconciliations/options')
  const records = useFetch<{ list: Reconciliation[]; total: number; page: number; pageSize: number }>('/purchase/reconciliations', { page, status: status || undefined })
  const detail = useFetch<Reconciliation>(typeof selection === 'number' ? `/purchase/reconciliations/${selection}` : null)
  // useFetch 保留上次成功结果用于重试，切换详情时必须等到所选 ID 返回。
  const current = detail.data?.id === selection ? detail.data : null
  const reload = () => { void records.reload(); void options.reload() }
  const close = () => { if (!busy) setSelection(null) }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1>采购对账</h1>
        <div className="flex items-center gap-2">
          <button className="btn-ghost btn-sm" onClick={reload}><RefreshCw size={14} />刷新</button>
          {options.data?.can_edit && <button className="btn-primary btn-sm" onClick={() => setSelection('new')}><Plus size={14} />新建对账单</button>}
        </div>
      </div>
      <Card>
        <label className="flex max-w-52 items-center gap-3 text-sm"><span className="shrink-0">状态</span>
          <select className="input" value={status} onChange={event => { setPage(1); setStatus(event.target.value) }}>
            <option value="">全部</option>
            {Object.entries(RECORD_STATUS).map(([value, item]) => <option key={value} value={value}>{item.text}</option>)}
          </select>
        </label>
      </Card>
      {(records.error || options.error) && <p role="alert" className="text-sm text-red-700">{records.error || options.error}</p>}
      {!records.error && <Card pad={false}>
        <Table data={records.data?.list || []} loading={records.loading} empty="暂无采购对账单" columns={[
          { key: 'doc_no', title: '对账单号', render: row => <button className="link" onClick={() => setSelection(row.id)}>{row.doc_no}</button> },
          { key: 'supplier_name', title: '供应商' },
          { key: 'warehouse_name', title: '收货仓库' },
          { key: 'match_mode', title: '对账方式', render: (row: Reconciliation) => MODE_LABEL[row.match_mode] },
          { key: 'period', title: '对账期间', render: row => `${row.period_start} 至 ${row.period_end}` },
          { key: 'system_amount', title: 'ERP 净额', align: 'right', render: row => money(row.totals.system_amount) },
          { key: 'supplier_amount', title: '供应商净额', align: 'right', render: row => money(row.totals.supplier_amount) },
          { key: 'diff_amount', title: '差额', align: 'right', render: row => money(row.totals.diff_amount) },
          { key: 'status', title: '状态', render: (row: Reconciliation) => <Status value={RECORD_STATUS[row.status].tone} text={RECORD_STATUS[row.status].text} /> }
        ]} />
        {!!records.data?.total && <Pagination page={page} pageSize={records.data.pageSize} total={records.data.total} onChange={setPage} />}
      </Card>}
      <Modal open={selection !== null} onClose={close} title={selection === 'new' ? '新建采购对账单' : current?.doc_no || '采购对账单'} width={1180}>
        {selection === 'new' && options.data && <ReconciliationEditor key="new" options={options.data} busy={busy} setBusy={setBusy} onClose={close} onSaved={row => { detail.setData(row); setSelection(row.id); void records.reload() }} />}
        {typeof selection === 'number' && (detail.error || options.error
          ? <p role="alert" className="text-sm text-red-700">{detail.error || options.error} <button className="link" onClick={() => { void detail.reload(); void options.reload() }}>重试</button></p>
          : current && options.data
            ? <ReconciliationEditor key={`${current.id}:${current.revision}`} options={options.data} record={current} busy={busy} setBusy={setBusy} onClose={close} onSaved={row => { detail.setData(row); void records.reload() }} />
            : <p role="status" className="text-sm text-ink-600">正在读取对账单…</p>)}
      </Modal>
    </div>
  )
}

function ReconciliationEditor({ options, record, busy, setBusy, onClose, onSaved }: {
  options: Options; record?: Reconciliation; busy: boolean; setBusy: (value: boolean) => void
  onClose: () => void; onSaved: (row: Reconciliation) => void
}) {
  const nextRow = useRef(0)
  const [scope, setScope] = useState<Scope>(record ?? { supplier_id: 0, warehouse_id: 0, period_start: '', period_end: '', match_mode: 'daily' })
  const [reference, setReference] = useState(record?.supplier_reference || '')
  const [remark, setRemark] = useState(record?.remark || '')
  const [rows, setRows] = useState<BillRow[]>(() => (record?.lines ?? []).filter(line => line.supplier_amount != null).map(line => ({
    key: nextRow.current++, source_type: line.source_type, doc_no: line.doc_no, qty: line.supplier_qty == null ? '' : String(line.supplier_qty), amount: String(line.supplier_amount)
  })))
  const [pasted, setPasted] = useState('')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [changed, setChanged] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const daily = scope.match_mode === 'daily'
  const scopeLocked = !!(rows.length || reference.trim() || remark.trim() || pasted.trim())
  const editable = options.can_edit && record?.status !== 'confirmed'
  const canConfirm = options.can_confirm && record?.status === 'draft' && record.lines.length > 0 && record.lines.every(line => line.status === 'matched') && !changed

  const updateScope = (patch: Partial<Scope>) => { setScope(value => ({ ...value, ...patch })); setPreview(null) }
  const updateRow = (key: number, patch: Partial<BillFields>) => {
    setRows(values => values.map(row => row.key === key ? { ...row, ...patch } : row))
    setChanged(true)
  }
  const appendRows = (values: BillFields[]) => {
    const additions = values.map(row => ({ ...row, key: nextRow.current++ }))
    setRows(current => [...current, ...additions])
    setChanged(true)
  }
  const previewSystem = async () => {
    if (!scope.supplier_id || !scope.warehouse_id || !scope.period_start || !scope.period_end) return toast('请选择供应商、仓库和期间。', 'error')
    setBusy(true)
    try {
      setPreview((await api.get('/purchase/reconciliations/preview', scope)).data)
    } catch (error: any) {
      setPreview(null)
      toast(error.message, 'error')
    } finally { setBusy(false) }
  }
  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (!editable || busy || (!record && !preview)) return
    setBusy(true)
    const bill = {
      supplier_reference: reference.trim() || null,
      remark: remark.trim() || null,
      supplier_lines: rows.map(row => ({ source_type: row.source_type, doc_no: row.doc_no.trim(), qty: daily && !row.qty.trim() ? null : row.qty, amount: row.amount }))
    }
    try {
      const result = record
        ? await api.put(`/purchase/reconciliations/${record.id}`, { ...bill, revision: record.revision })
        : await api.post('/purchase/reconciliations', { ...scope, ...bill })
      toast('对账结果已保存')
      onSaved(result.data)
    } catch (error: any) { toast(error.message, 'error') }
    finally { setBusy(false) }
  }
  const confirmRecord = async () => {
    if (!record || !canConfirm || busy) return
    setBusy(true)
    try {
      const result = await api.post(`/purchase/reconciliations/${record.id}/confirm`, { revision: record.revision })
      toast('对账已确认')
      onSaved(result.data)
    } catch (error: any) { toast(error.message, 'error') }
    finally { setBusy(false); setConfirming(false) }
  }

  return (
    <form onSubmit={save} className="space-y-4">
      {!record ? <div className="space-y-2">
      <fieldset disabled={busy || scopeLocked} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Field label="供应商"><select className="input" value={scope.supplier_id} onChange={event => updateScope({ supplier_id: Number(event.target.value) })}>
          <option value={0}>请选择</option>{options.suppliers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></Field>
        <Field label="收货仓库"><select className="input" value={scope.warehouse_id} onChange={event => updateScope({ warehouse_id: Number(event.target.value) })}>
          <option value={0}>请选择</option>{options.warehouses.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></Field>
        <Field label="对账方式"><select className="input" value={scope.match_mode} onChange={event => updateScope({ match_mode: event.target.value as MatchMode })}>
          <option value="daily">按日净额</option><option value="document">按单据</option>
        </select></Field>
        <Field label="开始日期"><input className="input" type="date" value={scope.period_start} onInput={event => updateScope({ period_start: event.currentTarget.value })} /></Field>
        <Field label="结束日期"><input className="input" type="date" min={scope.period_start} value={scope.period_end} onInput={event => updateScope({ period_end: event.currentTarget.value })} /></Field>
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={previewSystem}>读取 ERP 收退货</button>
        {scopeLocked && <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => { setRows([]); setReference(''); setRemark(''); setPasted(''); setPreview(null) }}>清空账单并更改范围</button>}
      </div>
      </div> : <div className="flex flex-wrap gap-4 text-sm text-ink-700">
        <span>{record.supplier_name}</span><span>{record.warehouse_name}</span><span>{record.period_start} 至 {record.period_end}</span><span>{MODE_LABEL[record.match_mode]}</span>
        <Status value={RECORD_STATUS[record.status].tone} text={RECORD_STATUS[record.status].text} />
        {record.confirmed_at && <span>确认时间 {record.confirmed_at}</span>}
        {!editable && record.supplier_reference && <span>供应商账单编号 {record.supplier_reference}</span>}
        {!editable && record.remark && <span>备注 {record.remark}</span>}
      </div>}

      {(preview || record) && <div className="grid gap-3 sm:grid-cols-3">
        <StatCard label="ERP 单据净额" value={money((record || preview)?.totals.system_amount)} sub="入库减退货" />
        {record && <StatCard label="供应商账单净额" value={money(record.totals.supplier_amount)} />}
        {record && <StatCard label="净额差" value={money(record.totals.diff_amount)} sub="ERP 减供应商" tone={record.status === 'difference' ? 'amber' : 'brand'} />}
      </div>}

      {(preview || record) && <Card>
        <SectionTitle title={record ? '匹配结果' : 'ERP 收退货单据'} desc={daily ? '按 ERP 收退货业务日和供应商账单日期核对。日期不同时分别列出，再用期间净额复核。' : '退货明细以正数展示，净额汇总时扣减。'} />
        <Table data={(record || preview)?.lines || []} empty="该范围内暂无有效收退货单据" rowKey={line => `${line.source_type}:${line.doc_no}`} columns={[
          ...(daily ? [
            { key: 'doc_no', title: '业务日期' },
            { key: 'sources', title: 'ERP 来源单据', render: (line: SourceLine) => line.source_docs?.length ? (
              <details className="min-w-36">
                <summary className="cursor-pointer text-brand-700">查看 {line.source_docs.length} 张</summary>
                <ul className="mt-1 space-y-1">
                  {line.source_docs.map(doc => <li key={`${doc.source_type}:${doc.doc_no}`}>{TYPE_LABEL[doc.source_type]} {doc.doc_no} · {money(doc.system_amount)}{doc.order_no ? ` · 订单 ${doc.order_no}` : ''}</li>)}
                </ul>
              </details>
            ) : '—' }
          ] : [
            { key: 'source_type', title: '类型', render: (line: SourceLine) => TYPE_LABEL[line.source_type] },
            { key: 'doc_no', title: '单据号' },
            { key: 'order_no', title: '采购订单', render: (line: SourceLine) => line.order_no || '—' },
            { key: 'business_date', title: 'ERP 业务日期', render: (line: SourceLine) => line.business_date || '—' }
          ]),
          { key: 'system_qty', title: 'ERP 数量', align: 'right', render: line => quantity(line.system_qty) },
          { key: 'system_amount', title: 'ERP 单据金额', align: 'right', render: line => money(line.system_amount) },
          ...(record ? [
            { key: 'supplier_qty', title: '供应商数量', align: 'right' as const, render: (line: MatchedLine) => quantity(line.supplier_qty) },
            { key: 'supplier_amount', title: '供应商金额', align: 'right' as const, render: (line: MatchedLine) => money(line.supplier_amount) },
            { key: 'diff_qty', title: '数量差', align: 'right' as const, render: (line: MatchedLine) => quantity(line.diff_qty) },
            { key: 'diff_amount', title: '金额差', align: 'right' as const, render: (line: MatchedLine) => money(line.diff_amount) },
            { key: 'status', title: '结果', render: (line: MatchedLine) => <Status value={MATCH_STATUS[line.status].tone} text={MATCH_STATUS[line.status].text} /> }
          ] : [])
        ]} />
      </Card>}

      {editable && (preview || record) && <fieldset disabled={busy || confirming} className="space-y-3">
        <SectionTitle title="供应商账单" desc={daily ? '按所选仓库和业务日期填写供应商每日净额，退多收少时可填负数，数量可留空。' : '按单据号核对，金额请与 ERP 单据使用相同口径。手工录入退货时填写正数，汇总会扣减。'} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="供应商账单编号"><input className="input" value={reference} onChange={event => { setReference(event.target.value); setChanged(true) }} maxLength={120} /></Field>
          <Field label="差异说明或备注"><input className="input" value={remark} onChange={event => { setRemark(event.target.value); setChanged(true) }} maxLength={500} /></Field>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-ghost btn-sm" onClick={() => appendRows([{ source_type: daily ? 'daily' : 'receipt', doc_no: '', qty: '', amount: '' }])}><Plus size={13} />添加账单行</button>
          {preview && !rows.length && !!preview.lines.length && <button type="button" className="btn-ghost btn-sm" onClick={() => appendRows(preview.lines.map(line => ({ source_type: line.source_type, doc_no: line.doc_no, qty: '', amount: '' })))}>{daily ? '带入 ERP 日期' : '带入 ERP 单据号'}</button>}
        </div>
        <details className="rounded border border-ink-200 p-3">
          <summary className="cursor-pointer text-sm">从表格粘贴</summary>
          <label className="mt-3 block text-sm">
            {daily ? '按「日期、净额、数量」复制，数量一列可省略。每天填写一行。' : '按四列复制：类型（入库或退货）、单据号、数量、金额。退货带负号也可识别。'}
            <textarea className="input mt-2 min-h-20" aria-label="粘贴账单行" value={pasted} onChange={event => setPasted(event.target.value)} />
          </label>
          <button type="button" className="btn-ghost btn-sm mt-2" disabled={!pasted.trim()} onClick={() => {
            try {
              const parsed = parsePastedRows(pasted, daily)
              if (!parsed.length) return toast('没有可导入的账单行。', 'error')
              appendRows(parsed)
              setPasted('')
            } catch (error: any) { toast(error.message, 'error') }
          }}>添加粘贴的行</button>
        </details>
        {rows.map((row, index) => <div key={row.key} className={`grid items-end gap-2 ${daily ? 'sm:grid-cols-[minmax(8rem,1fr)_minmax(5rem,0.6fr)_minmax(5rem,0.6fr)_auto]' : 'sm:grid-cols-[7rem_minmax(8rem,1fr)_minmax(5rem,0.6fr)_minmax(5rem,0.6fr)_auto]'}`} aria-label={`账单第 ${index + 1} 行`}>
          {!daily && <Field label="类型"><select className="input" value={row.source_type} onChange={event => updateRow(row.key, { source_type: event.target.value as SourceType })}>
            <option value="receipt">入库</option><option value="return">退货</option>
          </select></Field>}
          <Field label={daily ? '供应商账单日期' : '单据号'}><input required className="input" type={daily ? 'date' : 'text'} value={row.doc_no} maxLength={daily ? undefined : 120} min={daily ? scope.period_start : undefined} max={daily ? scope.period_end : undefined} onInput={event => updateRow(row.key, { doc_no: event.currentTarget.value })} /></Field>
          <Field label={daily ? '数量（可选）' : '数量'}><input required={!daily} className="input" type="number" min={daily ? undefined : '0'} step="0.0001" value={row.qty} onChange={event => updateRow(row.key, { qty: event.target.value })} /></Field>
          <Field label={daily ? '净额' : '金额'}><input required className="input" type="number" min={daily ? undefined : '0'} step="0.01" value={row.amount} onChange={event => updateRow(row.key, { amount: event.target.value })} /></Field>
          <button type="button" className="btn-ghost btn-sm mb-2" aria-label={`移除第 ${index + 1} 行`} onClick={() => { setRows(values => values.filter(item => item.key !== row.key)); setChanged(true) }}>移除</button>
        </div>)}
      </fieldset>}

      {confirming && <p role="status" className="text-sm text-ink-700">确认后将锁定这份对账结果。后续采购结算和付款仍按原流程办理。</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={onClose}>关闭</button>
        {confirming && <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => setConfirming(false)}>取消确认</button>}
        {editable && (preview || record) && <button type="submit" className="btn-ghost btn-sm" disabled={busy || confirming}>保存并核对</button>}
        {canConfirm && <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={() => confirming ? void confirmRecord() : setConfirming(true)}>
          <FileCheck2 size={14} />{confirming ? '锁定并确认' : '确认对账'}
        </button>}
      </div>
    </form>
  )
}
