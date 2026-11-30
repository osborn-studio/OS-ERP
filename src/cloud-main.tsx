/**
 * ============================================================================
 * 文件标识：src/cloud-main.tsx ｜ 云端 React 应用入口
 * ============================================================================
 */
import React from 'react'
import ReactDOM from 'react-dom/client'
import CloudWorkspace from './pages/CloudWorkspace'
import './index.css'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode><CloudWorkspace /></React.StrictMode>
)
