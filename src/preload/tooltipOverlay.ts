import { contextBridge, ipcRenderer } from 'electron'

// Self-contained preload for the transparent tooltip overlay window (sandbox: true).
// Keep channel strings inline so Rollup never emits shared chunks.
contextBridge.exposeInMainWorld('stagehandTooltip', {
  onUpdate: (
    cb: (data: { seq: number; title: string; description?: string; hint?: string; keys?: string }) => void
  ) => {
    const handler = (
      _evt: Electron.IpcRendererEvent,
      data: { seq: number; title: string; description?: string; hint?: string; keys?: string }
    ) => cb(data)
    ipcRenderer.on('tooltip:render', handler)
    return () => ipcRenderer.removeListener('tooltip:render', handler)
  },
  reportMeasured: (seq: number, width: number, height: number) => {
    ipcRenderer.send('tooltip:measured', { seq, width, height })
  }
})
