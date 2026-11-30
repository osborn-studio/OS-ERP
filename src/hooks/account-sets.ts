/**
 * ============================================================================
 * 文件标识：src/hooks/account-sets.ts ｜ 后台与 POS 共用的登录账套选择
 * ============================================================================
 * 候选账套来自服务端目录。选择仅影响表单，登录成功后才更新当前会话。
 */
import { useState } from 'react'
import { useFetch } from '../components/ui'

type AccountSet = { code: string; accountSetName: string; visible: boolean; dealerPortal?: boolean }

export function useAccountSets(preferred: string, { dealerOnly = false } = {}) {
  const [chosen, select] = useState('')
  const { data, loading, error, reload } = useFetch<AccountSet[]>('/auth/industries')
  const accountSets = Array.isArray(data)
    ? data.filter((item) => (
      item.visible !== false &&
      typeof item.code === 'string' &&
      typeof item.accountSetName === 'string' && item.accountSetName.trim() &&
      (!dealerOnly || item.dealerPortal === true)
    ))
    : []
  const code = [chosen, preferred].find((value) => accountSets.some((item) => item.code === value)) || accountSets[0]?.code || ''
  const pending = loading || (!data && !error)
  return { accountSets, code, select, error, loading: pending, reload }
}
