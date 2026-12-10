// The renderer's types are the shared contract between main and the renderer
// (src/shared/ipc-contract.ts); this file keeps the import path every component uses.
import type { ElectronAPI } from '../../shared/ipc-contract'

export * from '../../shared/ipc-contract'

declare global {
  interface Window {
    electronAPI: ElectronAPI
  }
}
