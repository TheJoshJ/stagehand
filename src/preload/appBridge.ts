import { contextBridge, ipcRenderer } from 'electron'

/**
 * Minimal, tightly scoped bridge injected ONLY into trusted local origins
 * (e.g. localhost / 127.0.0.1). Allows embedded companion web apps
 * to query stream status or send announcements/chat without needing their own Twitch auth.
 *
 * Channel strings are kept inline so this preload remains a self-contained single file
 * compatible with Electron `sandbox: true` (no local chunk `require()` calls).
 */
contextBridge.exposeInMainWorld('stagehandHost', {
  isEmbedded: true,
  getStreamInfo: () => ipcRenderer.invoke('twitch:get-stream-info'),
  sendChatMessage: (message: string) => ipcRenderer.invoke('twitch:send-chat', message),
  sendAnnouncement: (message: string, color?: string) =>
    ipcRenderer.invoke('twitch:send-announcement', message, color),
  createMarker: (description?: string) => ipcRenderer.invoke('twitch:create-marker', description),
  openExternal: (url: string) => ipcRenderer.invoke('shell:open-external', url)
})
