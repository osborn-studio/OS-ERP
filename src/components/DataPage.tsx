/**
 * ============================================================================
 * 文件标识：src/components/DataPage.tsx ｜ 列表页骨架（搜索 + 筛选 + 分页 + 新增/编辑/删除 + 导出）：大多数业务列表页由它驱动，改它等于改所有列表页
 * ============================================================================
 * 【职责】列表页骨架（搜索 + 筛选 + 分页 + 新增/编辑/删除 + 导出）：大多数业务列表页由它驱动，改它等于改所有列表页
 *
 * 【说明】职责取自人工补充或本文件原有注释（不是新编的）。
 *
 * 【通用硬规矩】判据只有一处；接口只走 `src/api/client.ts`；改完跑 `npm run build` 与 `node scripts/regress-all.mjs`。
 * ============================================================================
 */

import { ReactNode, useEffect, useMemo, useState } from 'react'
import api from '../api/client'
import { Card, Field, Modal, Pagination, Table, toast, useList } from './ui'
import { Search, Plus, RefreshCw, Pencil, Trash2, Download } from 'lucide-react'

export type FieldType = 'text' | 'number' | 'select' | 'date' | 'textarea' | 'switch' | 'password'

export type FieldDef = {
  key: string
  label: string
  type?: FieldType
  options?: { value: any; label: string }[]
  /** 只读展示（表格列） */
  width?: number | string
  align?: 'left' | 'right' | 'center'
  render?: (row: any) => ReactNode
  /** 表单 */
  required?: boolean
  readOnly?: boolean
  /**
   * 只在**编辑**时只读（新建可填）。
   *
   * 为什么需要它：有些字段是「历史引用的键」—— 仓库编码、单据编号之类 ——
   * 建的时候必须自己填，改的时候**一个字都不能动**（改掉会让老单据指向一个查不到的对象）。
   * 后端也已经拒了（`WAREHOUSE_CODE_IMMUTABLE`）；这里只读是让用户**不用撞墙才知道**。
   */
  readOnlyOnEdit?: boolean
  placeholder?: string
  hint?: string
  default?: any
  /** 表格中隐藏 */
  formOnly?: boolean
  /** 表单中隐藏 */
  tableOnly?: boolean
  span?: 1 | 2
  /** 表单中按当前表单值条件显示；不显示的字段仍留在 body 里，由页面的 preparePayload 决定是否发送。 */
  showWhen?: (form: any) => boolean
  /** select 空选项的文案（默认「请选择」）。 */
  emptyLabel?: string
}

export function FilterBar({ children, onReset }: { children: ReactNode; onReset?: () => void }) {
  return (
    <Card className="suite-filter-bar mb-4" pad={false}>
      <div className="suite-filter-controls p-3 flex items-center gap-3 flex-wrap">
        <Search size={16} className="text-slate-500" aria-hidden="true" />
        {children}
        {onReset && (
          <button type="button" className="btn-ghost btn-sm" onClick={onReset}>
            重置
          </button>
        )}
      </div>
    </Card>
  )
}

export function Inp({
  value,
  onChange,
  placeholder,
  w = 160,
  type = 'text',
  disabled,
  min,
  max
}: {
  value: any
  onChange: (v: string) => void
  placeholder?: string
  w?: number
  type?: string
  /** 只读/禁用：已审批的 BOM 不许改母件与用途，用 disabled 而不是「点了才报错」 */
  disabled?: boolean
  min?: number
  max?: number
}) {
  return (
    <input
      className="input input-sm disabled:bg-slate-50 disabled:text-slate-400"
      style={{ width: w }}
      type={type}
      value={value ?? ''}
      placeholder={placeholder}
      aria-label={placeholder || (type === 'date' ? '日期' : undefined)}
      disabled={disabled}
      min={min}
      max={max}
      onChange={(e) => onChange(e.target.value)}
    />
  )
}

export function Sel({
  value,
  onChange,
  options,
  placeholder = '全部',
  w = 160,
  disabled
}: {
  value: any
  onChange: (v: string) => void
  options: { value: any; label: string }[]
  placeholder?: string
  w?: number
  disabled?: boolean
}) {
  return (
    <select
      className="input input-sm disabled:bg-slate-50 disabled:text-slate-400"
      style={{ width: w }}
      value={value ?? ''}
      aria-label={placeholder}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">{placeholder}</option>
      {options.map((o) => (
        <option key={String(o.value)} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  )
}

export function DateRange({
  from,
  to,
  onFrom,
  onTo
}: {
  from: any
  to: any
  onFrom: (v: string) => void
  onTo: (v: string) => void
}) {
  return (
    <div className="flex items-center gap-1.5">
      <Inp type="date" w={140} value={from} onChange={onFrom} />
      <span className="text-slate-400 text-[12px]">至</span>
      <Inp type="date" w={140} value={to} onChange={onTo} />
    </div>
  )
}

let dataPageSequence = 0

/**
 * 通用数据管理页：筛选 + 列表 + 分页 + 新增/编辑/删除
 * 适用于主数据与简单单据
 */
export default function DataPage({
  title,
  desc,
  path,
  fields,
  filters,
  initParams = {},
  canWrite = true,
  rowActions,
  onRowClick,
  extraToolbar,
  summaryRender,
  allowDelete = true,
  excelName,
  hideHeader = false,
  onExtraChange,
  preparePayload,
  formNotice,
  noCard = false,
  emptyScopeText,
  searchable = true
}: {
  title: string
  desc?: string
  path: string
  fields: FieldDef[]
  filters?: { key: string; type?: 'text' | 'select' | 'date'; label?: string; options?: { value: any; label: string }[]; w?: number }[]
  initParams?: Record<string, any>
  canWrite?: boolean
  rowActions?: (row: any, reload: () => void) => ReactNode
  onRowClick?: (row: any) => void
  extraToolbar?: ReactNode
  summaryRender?: (summary: any) => ReactNode
  allowDelete?: boolean
  excelName?: string
  hideHeader?: boolean
  onExtraChange?: (p: { keyword: string; filters: Record<string, any>; reload: () => void; total: number }) => void
  /** Optional page-specific request contract. Other pages retain their existing field serialization. */
  preparePayload?: (body: Record<string, any>, context: { isEditing: boolean }) => Record<string, any>
  /** Optional page-specific notice rendered above the form fields. */
  formNotice?: (form: any, context: { isEditing: boolean }) => ReactNode
  noCard?: boolean
  /** AC11：列表按账号数据范围裁剪后为空（且没有任何过滤 / 关键字、请求未失败）时显示的说明；不传则只显示表格自带的“暂无数据”。 */
  emptyScopeText?: string
  /** Only expose keyword search where the list API supports it; never filter just the loaded page. */
  searchable?: boolean
}) {
  const { list, total, loading, error: listError, page, pageSize, filters: f, setFilters, setPage, reload, summary } = useList(path, initParams)
  const [open, setOpen] = useState(false)
  const [form, setForm] = useState<any>({})
  const [saving, setSaving] = useState(false)
  const initialFilters = Object.fromEntries((filters || []).map((filter) => [filter.key, initParams[filter.key] ?? '']))
  const [draftFilters, setDraftFilters] = useState<Record<string, any>>(() => initialFilters)
  const [keyword, setKeyword] = useState(() => searchable ? String(initParams.keyword ?? '') : '')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [saveError, setSaveError] = useState('')
  const [formId] = useState(() => `suite-record-form-${++dataPageSequence}`)
  const appliedKeyword = searchable ? String(f.keyword ?? initParams.keyword ?? '') : ''
  const appliedFilters = Object.fromEntries((filters || []).map((filter) => [filter.key, f[filter.key] ?? initParams[filter.key] ?? '']))
  const hasValue = (value: any) => value !== '' && value !== null && value !== undefined
  const appliedFilterCount = Object.values(appliedFilters).filter(hasValue).length + (appliedKeyword ? 1 : 0)
  const hasUnappliedFilters = (searchable && keyword !== appliedKeyword) || JSON.stringify(draftFilters) !== JSON.stringify(appliedFilters)

  useEffect(() => {
    if (loading || listError) return
    const lastPage = Math.max(1, Math.ceil(total / pageSize))
    if (page > lastPage) setPage(lastPage)
  }, [loading, listError, total, pageSize, page, setPage])

  useEffect(() => {
    if (!open) return
    const init: any = {}
    for (const fd of fields) if (fd.default !== undefined) init[fd.key] = fd.default
    setForm((old: any) => ({ ...init, ...old }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const columns = useMemo(
    () =>
      fields
        .filter((fd) => !fd.formOnly)
        .map((fd) => ({
          key: fd.key,
          title: fd.label,
          width: fd.width,
          align: fd.align || (fd.type === 'number' ? 'right' as const : undefined),
          render: fd.render
            ? (row: any) => fd.render!(row)
            : (row: any) => {
                const v = row[fd.key]
                if (v === null || v === undefined || v === '') return <span className="text-slate-300">—</span>
                if (fd.type === 'switch') return v ? '是' : '否'
                if (fd.options) return fd.options.find((o) => String(o.value) === String(v))?.label ?? v
                return String(v)
              }
        })),
    [fields]
  )

  const openCreate = () => {
    setForm({})
    setFieldErrors({})
    setSaveError('')
    setOpen(true)
  }
  const openEdit = (row: any) => {
    setForm({ ...row })
    setFieldErrors({})
    setSaveError('')
    setOpen(true)
  }

  const save = async () => {
    if (saving) return
    const errors: Record<string, string> = {}
    for (const fd of fields) {
      const locked = fd.readOnly || (fd.readOnlyOnEdit && !!form.id)
      const visible = !fd.tableOnly && (!fd.showWhen || fd.showWhen(form))
      const value = form[fd.key]
      if (fd.required && !locked && visible && (value === undefined || value === null || (typeof value === 'string' && value.trim() === ''))) {
        errors[fd.key] = `请填写${fd.label}`
      }
    }
    setFieldErrors(errors)
    setSaveError('')
    if (Object.keys(errors).length > 0) {
      window.requestAnimationFrame(() => document.getElementById(`${formId}-${Object.keys(errors)[0]}`)?.focus())
      return
    }
    setSaving(true)
    try {
      const body: any = {}
      for (const fd of fields) if (!fd.readOnly && !fd.tableOnly) body[fd.key] = form[fd.key] ?? null
      const payload = preparePayload ? preparePayload(body, { isEditing: !!form.id }) : body
      if (form.id) await api.put(`${path}/${form.id}`, payload)
      else await api.post(path, payload)
      toast(form.id ? '已保存' : '已新增')
      setOpen(false)
      reload()
    } catch (e: any) {
      setSaveError(e.message || '保存失败，请检查填写内容后重试')
      toast(e.message || '保存失败', 'error')
    } finally {
      setSaving(false)
    }
  }

  const updateField = (key: string, value: any) => {
    setForm((current: any) => ({ ...current, [key]: value }))
    setFieldErrors((current) => ({ ...current, [key]: '' }))
    setSaveError('')
  }

  const applyFilters = () => setFilters({ ...draftFilters, ...(searchable ? { keyword } : {}) })
  const resetFilters = () => {
    setDraftFilters(initialFilters)
    setKeyword(searchable ? String(initParams.keyword ?? '') : '')
    setFilters({})
  }

  const remove = async (row: any) => {
    if (!confirm(`确认删除「${row.name || row.code || row.id}」？`)) return
    try {
      await api.del(`${path}/${row.id}`)
      toast('已删除')
      reload()
    } catch (e: any) {
      toast(e.message || '删除失败', 'error')
    }
  }

  const exportCsv = () => {
    const cols = columns.filter((c: any) => typeof c.render !== 'function' || true)
    const head = cols.map((c: any) => c.title).join(',')
    const rows = list.map((r: any) =>
      cols
        .map((c: any) => {
          const v = r[c.key]
          return typeof v === 'string' && v.includes(',') ? `"${v}"` : v ?? ''
        })
        .join(',')
    )
    const blob = new Blob(['\ufeff' + [head, ...rows].join('\n')], { type: 'text/csv;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `${excelName || title}.csv`
    a.click()
  }

  return (
    <div className="suite-data-page">
      {!hideHeader && (
        <div className="suite-page-heading flex items-start justify-between mb-4 gap-4 flex-wrap">
          <div>
            <h1 className="suite-page-title text-2xl font-semibold text-slate-800">{title}</h1>
            {desc && <p className="suite-page-description text-[13px] text-slate-500 mt-1 leading-relaxed">{desc}</p>}
          </div>
          <div className="suite-toolbar flex items-center gap-2 flex-wrap">
            {extraToolbar}
            <button type="button" className="btn-ghost btn-sm" onClick={() => reload()}>
              <RefreshCw size={13} /> 刷新
            </button>
            <button type="button" className="btn-ghost btn-sm" onClick={exportCsv} disabled={loading || !!listError || list.length === 0} title="导出当前页为 CSV 文件">
              <Download size={13} /> 导出当前页
            </button>
            {canWrite && (
              <button type="button" className="btn-primary btn-sm" onClick={openCreate}>
                <Plus size={14} /> 新增
              </button>
            )}
          </div>
        </div>
      )}
      {hideHeader && (
        <div className="suite-toolbar flex items-center justify-end gap-2 mb-3 flex-wrap">
          {extraToolbar}
          <button type="button" className="btn-ghost btn-sm" onClick={() => reload()}>
            <RefreshCw size={13} /> 刷新
          </button>
          <button type="button" className="btn-ghost btn-sm" onClick={exportCsv} disabled={loading || !!listError || list.length === 0} title="导出当前页为 CSV 文件">
            <Download size={13} /> 导出当前页
          </button>
          {canWrite && (
            <button type="button" className="btn-primary btn-sm" onClick={openCreate}>
              <Plus size={14} /> 新增
            </button>
          )}
        </div>
      )}

      {(searchable || !!filters?.length) && <form onSubmit={(event) => { event.preventDefault(); applyFilters() }} aria-label={`${title}筛选`}>
        <FilterBar onReset={resetFilters}>
          {searchable && <Inp value={keyword} onChange={setKeyword} placeholder="关键词搜索" w={200} />}
          {(filters || []).map((ft) =>
            ft.type === 'select' ? (
              <Sel
                key={ft.key}
                value={draftFilters[ft.key]}
                onChange={(v) => setDraftFilters({ ...draftFilters, [ft.key]: v })}
                options={ft.options || []}
                placeholder={ft.label || '全部'}
                w={ft.w}
              />
            ) : (
              <Inp
                key={ft.key}
                type={ft.type === 'date' ? 'date' : 'text'}
                value={draftFilters[ft.key]}
                onChange={(v) => setDraftFilters({ ...draftFilters, [ft.key]: v })}
                placeholder={ft.label}
                w={ft.w}
              />
            )
          )}
          <button type="submit" className="btn-primary btn-sm" aria-busy={loading}>
            查询
          </button>
        </FilterBar>
      </form>}

      {listError && (
        <div role="alert" className="suite-list-error mb-4 rounded border border-red-200 bg-red-50 p-3 text-[13px] text-red-700 flex items-center justify-between gap-3 flex-wrap">
          <div><strong>数据加载失败</strong><p className="mt-1">{listError}</p>{list.length > 0 && <p className="mt-1">当前保留上一次成功加载的结果，请重试获取最新数据。</p>}</div>
          <button type="button" className="btn-ghost btn-sm" onClick={() => reload()}>重试</button>
        </div>
      )}

      {summaryRender?.(summary)}

      {/* AC11：范围内本来就没有数据 ≠ 过滤后没有结果；有过滤 / 关键字 / 请求失败时不显示，避免把别的原因画成“范围为空” */}
      {emptyScopeText && !loading && !listError && list.length === 0 && appliedFilterCount === 0 && (
        <div role="status" data-testid="empty-scope-hint" className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-800">
          {emptyScopeText}
        </div>
      )}
      <Card pad={false}>
        <div className="suite-result-bar flex items-center justify-between gap-3 flex-wrap px-4 py-3 border-b border-slate-200 text-[13px] text-slate-500">
          <span className="suite-result-summary">{title}列表 <span className="ml-2">{loading ? '正在加载…' : `共 ${total.toLocaleString('zh-CN')} 条`}</span></span>
          <span role="status" aria-live="polite">{hasUnappliedFilters ? '筛选条件已修改，点击查询应用' : appliedFilterCount > 0 ? `已应用 ${appliedFilterCount} 项筛选` : '显示当前权限范围内的数据'}</span>
        </div>
        <Table
          columns={
            canWrite || rowActions
              ? [
                  ...columns,
                  {
                    key: '__act',
                    title: '操作',
                    width: 150,
                    render: (row: any) => (
                      <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                        {rowActions?.(row, reload)}
                        {canWrite && (
                          <button type="button" className="link text-[13px] inline-flex items-center gap-1" onClick={() => openEdit(row)}>
                            <Pencil size={12} /> 编辑
                          </button>
                        )}
                        {canWrite && allowDelete && (
                          <button
                            type="button"
                            className="text-[13px] text-red-500 hover:text-red-600 inline-flex items-center gap-1"
                            onClick={() => remove(row)}
                          >
                            <Trash2 size={12} /> 删除
                          </button>
                        )}
                      </div>
                    )
                  }
                ]
              : columns
          }
          data={list}
          loading={loading}
          onRowClick={onRowClick}
          empty={listError ? '数据尚未加载成功，请点击重试' : appliedFilterCount > 0 ? '没有符合条件的记录，请调整筛选后重新查询' : '暂无数据'}
        />
        <div className="px-3 pb-3">
          <Pagination page={page} pageSize={pageSize} total={total} onChange={setPage} />
        </div>
      </Card>

      <Modal
        open={open}
        title={form.id ? `编辑${title}` : `新增${title}`}
        onClose={() => { if (!saving) setOpen(false) }}
        footer={
          <>
            <button type="button" className="btn-ghost" disabled={saving} onClick={() => setOpen(false)}>
              取消
            </button>
            <button type="submit" form={formId} className="btn-primary" disabled={saving}>
              {saving ? '保存中…' : '保存'}
            </button>
          </>
        }
      >
        <form id={formId} onSubmit={(event) => { event.preventDefault(); void save() }} noValidate>
          {formNotice?.(form, { isEditing: !!form.id })}
          {saveError && <div role="alert" className="mb-4 rounded border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-700">{saveError}</div>}
          <div className="suite-form-grid grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-4">
          {fields
            .filter((fd) => !fd.tableOnly && (!fd.showWhen || fd.showWhen(form)))
            .map((fd) => (
              <div key={fd.key} className={`suite-form-field ${fd.span === 2 ? 'sm:col-span-2' : ''}`}>
                <Field label={fd.label} required={fd.required} hint={fd.hint} error={fieldErrors[fd.key]} errorId={`${formId}-${fd.key}-error`}>
                  {fd.readOnly || (fd.readOnlyOnEdit && !!form.id) ? (
                    <input id={`${formId}-${fd.key}`} className="input bg-slate-50 text-slate-500" readOnly value={form[fd.key] ?? '—'} />
                  ) : fd.type === 'select' ? (
                    <select id={`${formId}-${fd.key}`} aria-required={fd.required} aria-invalid={!!fieldErrors[fd.key]} aria-describedby={fieldErrors[fd.key] ? `${formId}-${fd.key}-error` : undefined} className="input" value={form[fd.key] ?? ''} onChange={(e) => updateField(fd.key, e.target.value)}>
                      <option value="">{fd.emptyLabel ?? '请选择'}</option>
                      {(fd.options || []).map((o) => (
                        <option key={String(o.value)} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  ) : fd.type === 'textarea' ? (
                    <textarea
                      id={`${formId}-${fd.key}`}
                      aria-required={fd.required}
                      aria-invalid={!!fieldErrors[fd.key]}
                      aria-describedby={fieldErrors[fd.key] ? `${formId}-${fd.key}-error` : undefined}
                      className="input h-20 py-2"
                      value={form[fd.key] ?? ''}
                      placeholder={fd.placeholder}
                      onChange={(e) => updateField(fd.key, e.target.value)}
                    />
                  ) : fd.type === 'switch' ? (
                    <select id={`${formId}-${fd.key}`} aria-required={fd.required} aria-invalid={!!fieldErrors[fd.key]} aria-describedby={fieldErrors[fd.key] ? `${formId}-${fd.key}-error` : undefined} className="input" value={form[fd.key] ?? 1} onChange={(e) => updateField(fd.key, Number(e.target.value))}>
                      <option value={1}>是</option>
                      <option value={0}>否</option>
                    </select>
                  ) : (
                    <input
                      id={`${formId}-${fd.key}`}
                      aria-required={fd.required}
                      aria-invalid={!!fieldErrors[fd.key]}
                      aria-describedby={fieldErrors[fd.key] ? `${formId}-${fd.key}-error` : undefined}
                      className="input"
                      type={fd.type === 'number' ? 'number' : fd.type === 'date' ? 'date' : fd.type === 'password' ? 'password' : 'text'}
                      value={form[fd.key] ?? ''}
                      placeholder={fd.placeholder}
                      onChange={(e) =>
                        updateField(fd.key, fd.type === 'number' ? (e.target.value === '' ? null : Number(e.target.value)) : e.target.value)
                      }
                    />
                  )}
                </Field>
              </div>
            ))}
          </div>
        </form>
      </Modal>
    </div>
  )
}
