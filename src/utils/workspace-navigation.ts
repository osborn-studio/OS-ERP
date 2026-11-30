/**
 * ============================================================================
 * 文件标识：src/utils/workspace-navigation.ts ｜ 套件导航检索与最近使用
 * 只接受已经过角色、行业和能力过滤的菜单；缓存只保存页面路径，不保存单据或业务数据。
 * ============================================================================
 */
export type WorkspaceEntry = { key: string; title: string; path: string; group: string }
type VisibleMenu = { key: string; label: string; path?: string; children?: { key: string; label: string; path: string }[] }

export function workspaceEntries(menus: VisibleMenu[]): WorkspaceEntry[] {
  return menus.flatMap((menu) => menu.children
    ? menu.children.map((child) => ({ key: `${menu.key}/${child.key}`, title: child.label, path: child.path, group: menu.label }))
    : menu.path ? [{ key: menu.key, title: menu.label, path: menu.path, group: '工作空间' }] : [])
    .filter((entry) => entry.path.startsWith('/') && !entry.path.startsWith('//'))
}

export function searchWorkspaceEntries(entries: WorkspaceEntry[], query: string): WorkspaceEntry[] {
  const words = query.normalize('NFKC').trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  return entries.filter((entry) => words.every((word) => `${entry.title} ${entry.group}`.normalize('NFKC').toLocaleLowerCase().includes(word)))
}

export function currentWorkspaceEntry(entries: WorkspaceEntry[], pathname: string): WorkspaceEntry | undefined {
  return entries.filter((entry) => entry.path === '/' ? pathname === '/' : pathname === entry.path || pathname.startsWith(`${entry.path}/`))
    .sort((a, b) => b.path.length - a.path.length)[0]
}

export function recentWorkspaceEntries(raw: string | null, entries: WorkspaceEntry[]): WorkspaceEntry[] {
  try {
    const paths: unknown = JSON.parse(raw || '[]')
    if (!Array.isArray(paths)) return []
    return [...new Set(paths.filter((path): path is string => typeof path === 'string'))]
      .map((path) => entries.find((entry) => entry.path === path)).filter((entry): entry is WorkspaceEntry => !!entry).slice(0, 6)
  } catch { return [] }
}
