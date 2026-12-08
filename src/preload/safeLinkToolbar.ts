import { contextBridge, ipcRenderer } from 'electron'

/**
 * Self-contained preload ONLY for the Safe Link Viewer's own trusted top toolbar.
 * NEVER attached to the untrusted webpage WebContentsView.
 */
contextBridge.exposeInMainWorld('safeLinkBar', {
  getState: () => ipcRenderer.invoke('safelink:get-state'),
  toggleMute: () => ipcRenderer.invoke('safelink:toggle-mute'),
  goBack: () => ipcRenderer.invoke('safelink:go-back'),
  reload: () => ipcRenderer.invoke('safelink:reload'),
  openExternal: () => ipcRenderer.invoke('safelink:open-external'),
  close: () => ipcRenderer.invoke('safelink:close'),
  onStateChange: (cb: (state: unknown) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, state: unknown) => cb(state)
    ipcRenderer.on('safelink:state-changed', listener)
    return () => ipcRenderer.removeListener('safelink:state-changed', listener)
  }
})
