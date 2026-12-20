import React from 'react'
import ReactDOM from 'react-dom/client'
import { loader } from '@monaco-editor/react'
import * as monaco from 'monaco-editor'
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker'
import { StudioApp } from './studio/StudioApp'
import './styles.css'

const BrowserEditor = React.lazy(() => import('./App').then(({ App }) => ({ default: App })))

// Both hosts use the exact Monaco runtime used to register KAG providers.
// Avoid an external loader and avoid running the browser RPC UI in Studio.
loader.config({ monaco })
self.MonacoEnvironment = { getWorker: () => new EditorWorker() }
if (window.caesuraStudio) {
  document.documentElement.lang = 'zh-CN'
  document.title = 'Caesura Studio'
  const icon = document.createElement('link')
  icon.rel = 'icon'
  icon.href = './studio-icon.png'
  document.head.append(icon)
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {window.caesuraStudio ? <StudioApp bridge={window.caesuraStudio} /> :
      <React.Suspense fallback={null}><BrowserEditor /></React.Suspense>}
  </React.StrictMode>,
)
