/**
 * ============================================================================
 * 文件标识：tests/suite-navigation.test.mjs ｜ 导航上下文与最近使用隔离
 * ============================================================================
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const code = ts.transpileModule(readFileSync(new URL('../src/utils/workspace-navigation.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext }
}).outputText
const { workspaceEntries, searchWorkspaceEntries, currentWorkspaceEntry, recentWorkspaceEntries } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
const profiles = ts.transpileModule(readFileSync(new URL('../src/constants/role-workspaces.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext }
}).outputText
const { roleWorkspace, canOpenWorkspaceTask } = await import(`data:text/javascript;base64,${Buffer.from(profiles).toString('base64')}`)
const allowed = workspaceEntries([
  { key: 'home', label: '经营看板', path: '/' },
  { key: 'stock', label: '存货管理', children: [{ key: 'stocks', label: '库存查询', path: '/inventory/stocks' }] },
  { key: 'dealer', label: '经销商管理', children: [{ key: 'list', label: '经销商总览', path: '/dealers' }, { key: 'policies', label: '返点政策', path: '/dealers/policies' }] }
])

test('search only offers the supplied visible menu, including module words', () => {
  assert.deepEqual(searchWorkspaceEntries(allowed, '存货 库存').map((entry) => entry.path), ['/inventory/stocks'])
  assert.deepEqual(searchWorkspaceEntries(allowed, '系统 用户'), [])
  assert.deepEqual(searchWorkspaceEntries(allowed, '  '), allowed)
  assert.deepEqual(workspaceEntries([{ key: 'bad', label: '外部', path: '//outside.example/path' }]), [])
})

test('details select the longest complete route prefix, not a sibling or home', () => {
  assert.equal(currentWorkspaceEntry(allowed, '/dealers/policies/42')?.title, '返点政策')
  assert.equal(currentWorkspaceEntry(allowed, '/dealers/42')?.title, '经销商总览')
  assert.equal(currentWorkspaceEntry(allowed, '/dealers-other'), undefined)
  assert.equal(currentWorkspaceEntry(allowed, '/')?.title, '经营看板')
})

test('old or tampered recents cannot restore unavailable functions or external links', () => {
  const raw = JSON.stringify(['/system/users', '//outside.example', '/inventory/stocks', '/inventory/stocks', '/dealers'])
  assert.deepEqual(recentWorkspaceEntries(raw, allowed).map((entry) => entry.path), ['/inventory/stocks', '/dealers'])
  assert.deepEqual(recentWorkspaceEntries(raw, allowed.filter((entry) => entry.path === '/')), [])
  assert.deepEqual(recentWorkspaceEntries('{broken', allowed), [])
  assert.deepEqual(recentWorkspaceEntries('{"path":"/dealers"}', allowed), [])
})

test('role workspaces use effective permissions and tailor supply-chain focus to each account set', () => {
  const scm = { role: 'scm', orgScope: { scope: 'all' }, permissions: ['purchase.order.view', 'order.view', 'inventory.stock.view'] }
  assert.deepEqual(roleWorkspace(scm, 'cosmetic').tasks.map(task => task.path), ['/purchase/workbench', '/purchase/reconciliations', '/inventory/availability'])
  assert.deepEqual(roleWorkspace(scm, 'food').tasks.map(task => task.path), ['/purchase/workbench', '/order-center', '/inventory/alerts', '/purchase/reconciliations'])
  assert.equal(canOpenWorkspaceTask('/system/users', scm), false)

  const secondary = { role: 'purchase', primary_role_inactive: true, orgScope: { scope: 'org' }, permissions: ['finance.voucher.view', 'finance.receipt.view'] }
  assert.deepEqual(roleWorkspace(secondary, 'food').tasks.map(task => task.path), ['/finance/receivables'])
  assert.equal(roleWorkspace({ ...secondary, orgScope: { scope: 'none' } }, 'food').tasks.length, 0)
  assert.equal(roleWorkspace({ role: 'dealer', dealer_id: 1, permissions: ['order.view'] }, 'food').tasks.length, 0)
})
