import { spawn } from 'child_process'
import { systemExe } from '../local-exe'
import { stopTreeOnAbort, type AbortableChild } from './stop-on-abort-pure'

/** Stops `child` and what it started when `signal` aborts (stop-on-abort-pure.ts). */
export function stopOnAbort(child: AbortableChild, signal: AbortSignal): void {
  stopTreeOnAbort(child, signal, process.platform, (args) =>
    spawn(systemExe('taskkill.exe'), args, { windowsHide: true, stdio: 'ignore' }).on('error', () => {})
  )
}
