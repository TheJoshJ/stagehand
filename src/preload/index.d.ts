import type { StagehandApi } from '@shared/ipc'

declare global {
  interface Window {
    stagehand: StagehandApi
  }
}
