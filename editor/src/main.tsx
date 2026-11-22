import React from 'react'
import ReactDOM from 'react-dom/client'
import { loader } from '@monaco-editor/react'
import * as monaco from 'monaco-editor'
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker'
import { App } from './App'
import { StudioApp } from './studio/StudioApp'
import './styles.css'

if (window.caesuraStudio) {
  // Studio renders entirely from app resources, even on an offline machine.
  loader.config({ monaco })
  self.MonacoEnvironment = { getWorker: () => new EditorWorker() }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {window.caesuraStudio ? <StudioApp bridge={window.caesuraStudio} /> : <App />}
  </React.StrictMode>,
)
