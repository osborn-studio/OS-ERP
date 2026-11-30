/**
 * ============================================================================
 * 文件标识：src/components/RoleWorkspace.tsx ｜ 按岗位显示的常用入口
 * ============================================================================
 * 【职责】展示账号可访问的岗位任务及数据范围入口。
 */
import { Link } from 'react-router-dom'
import { ChevronRight } from 'lucide-react'
import { roleWorkspace, type WorkspaceAccount } from '../constants/role-workspaces'
import { Card, SectionTitle } from './ui'

export default function RoleWorkspace({ account, industry, compact = false }: {
  account: WorkspaceAccount; industry: string; compact?: boolean
}) {
  const workspace = roleWorkspace(account, industry)
  return (
    <div className="space-y-4">
      {!compact && <h1>{workspace.title}</h1>}
      <Card>
        <SectionTitle title={compact ? workspace.title : '常用任务'} />
        {workspace.tasks.length > 0 ? (
          <nav className="grid gap-2 md:grid-cols-2 2xl:grid-cols-3" aria-label="岗位常用任务">
            {workspace.tasks.map(task => (
              <Link key={task.path} to={task.path} className="flex items-center justify-between gap-3 rounded-md border border-ink-200 px-4 py-3 hover:border-brand-300 hover:bg-brand-50">
                <span>
                  <span className="block text-sm font-medium text-ink-900">{task.title}</span>
                  <span className="mt-0.5 block text-[12px] text-ink-600">{task.description}</span>
                </span>
                <ChevronRight size={16} className="shrink-0 text-ink-500" aria-hidden="true" />
              </Link>
            ))}
          </nav>
        ) : <p className="text-sm text-ink-600">当前账号暂无可用的岗位任务。</p>}
        {!compact && <Link to="/system/my-scope" className="link mt-3 inline-block text-sm">查看我的数据范围</Link>}
      </Card>
    </div>
  )
}
