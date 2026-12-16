/**
 * The Servers screen's data and the connection prompts of a Remote Session: hosts, shared
 * credentials, groups, tests, tunnels, VPNs on a gateway, SSH keys and trusted host keys,
 * and the secret a connect asks for. Owns the pending host-secret prompts; index.ts reads
 * them for ops:pending through pendingHostSecretRequests. The sinks the ssh modules push
 * through are set in registerSshIpc, which index.ts calls as it loads.
 */
import { ipcMain } from 'electron'
import {
  listHosts,
  saveHost,
  deleteHost,
  getHost,
  testConnection,
  testClaude,
  askAgainAboutHostKeys,
  secretStorageState,
  listCredentials,
  saveCredential,
  deleteCredential,
  getStoredCredential,
  hostIdsUsingCredential,
  listGroups,
  saveGroup,
  deleteGroup,
  getStoredGroup,
  hostIdsInheritingGroup,
  hostIdsTakingGroupJumpOf,
  getJumpFor,
  hostIdsBehindGateway,
  SshHostInput,
  type SshCredentialInput,
  type SshGroupInput
} from './ssh'
import { toPublicHost } from './ssh-host-pure'
import { closeServerWindow } from './server-window'
import { forgetSpecs } from './remote-specs'
import { credentialConnectionChanged, hostConnectionChanged } from './ssh-credential-pure'
import { listSshKeys, generateKey } from './ssh-keys'
import { forgetTrustedKey, listTrustedKeys, setHostKeyAuditSink } from './ssh-trust'
import { hostKeyAuditEvent } from './ssh-trust-pure'
import { isLabsOn } from './labs'
import { labsActionAllowed } from './labs-pure'
import { getHostWithSessionSecrets, setHostSecretAsker, sftpForceDisconnect, type HostSecretAsk } from './sftp'
import { vpnStatus, vpnSwitch } from './vpn-gateway'
import { forgetGatewayVpns, knownVpnStates, setVpnChangedSink } from './vpn-exec'
import {
  listActiveForwards,
  reconcileHostForwards,
  setForwardsChangedSink,
  startAutoForwards,
  startForward,
  stopForward,
  stopHostForwards
} from './port-forwards'
import type { OpsLedger } from './ops-audit'
import { t } from './i18n'
import { flagAttention, getMainWindow, send } from './main-window'

export interface SshIpcDeps {
  /** The ops audit ledger: a replaced or forgotten host key is logged there. */
  getOpsLedger: () => OpsLedger
  /** The OS account running Argos, as the audit line names it. */
  opsOperator: () => string
}

// Pending secret prompts of a Remote Session that is connecting (a password nobody saved, a
// key's passphrase, a keyboard-interactive question), keyed by a request id. A sibling of the
// ops prompt above, on its own channels so the ops flow stays as it was; the renderer shows
// both in the same masked dialog. Main window only, both ways. The answer goes to sftp.ts,
// which keeps it in memory for the connection or, when the user ticked "save" on a login
// password, saves it; it is never logged or sent anywhere else.
const pendingHostSecrets = new Map<
  string,
  { req: Record<string, unknown>; canSave: boolean; finish: (answer: { value: string; save: boolean } | null) => void }
>()
let hostSecretSeq = 0

function requestHostSecret(req: HostSecretAsk, signal: AbortSignal): Promise<{ value: string; save: boolean } | null> {
  if (signal.aborted || !getMainWindow()) return Promise.resolve(null)
  hostSecretSeq += 1
  const requestId = `hostsecret_${hostSecretSeq}_${Date.now().toString(36)}`
  return new Promise((resolve) => {
    const finish = (answer: { value: string; save: boolean } | null) => {
      signal.removeEventListener('abort', onAbort)
      if (!pendingHostSecrets.delete(requestId)) return
      // Gone from the renderer too when main stopped waiting (a disconnect, a dropped link).
      if (!answer) send('ssh:secret-cancel', { requestId })
      resolve(answer)
    }
    const onAbort = () => finish(null)
    const payload = {
      source: 'host',
      requestId,
      hostId: req.hostId,
      hostName: req.hostName,
      kind: req.kind,
      prompt: req.prompt,
      echo: req.echo,
      canSave: req.canSave
    }
    pendingHostSecrets.set(requestId, { req: payload, canSave: req.canSave, finish })
    signal.addEventListener('abort', onAbort, { once: true })
    send('ssh:secret-request', payload)
    flagAttention('approval')
  })
}

/** Every host-secret prompt still waiting, as it was sent (for ops:pending). */
export function pendingHostSecretRequests(): Record<string, unknown>[] {
  return [...pendingHostSecrets.values()].map((p) => p.req)
}

/** Registers the handlers and the ssh modules' sinks; called once, from index.ts as it loads. */
export function registerSshIpc(deps: SshIpcDeps): void {
  setHostSecretAsker(requestHostSecret)

  ipcMain.handle('ssh:secret-response', (e, payload: { requestId?: unknown; value?: unknown; save?: unknown }) => {
    if (e.sender !== getMainWindow()?.webContents) return { ok: false }
    const pending = payload && typeof payload.requestId === 'string' ? pendingHostSecrets.get(payload.requestId) : undefined
    if (!pending) return { ok: true }
    // "Save" only counts where main offered it, whatever the renderer sends.
    pending.finish(
      typeof payload.value === 'string' ? { value: payload.value, save: pending.canSave && payload.save === true } : null
    )
    return { ok: true }
  })

  // ─── SSH hosts / remote ─────────────────────────────────────────────────────

  ipcMain.handle('ssh:list', () => listHosts())

  /**
   * Closes a host's pooled connection and its tunnels, and the same for every host that rides it
   * as a gateway: their channels die with it. Explicitly as well as through the connection's
   * close: a connection the pool already let go of is not ended by the disconnect, and tunnels
   * riding it would stay up.
   */
  function closeHostConnection(hostId: string): void {
    for (const id of [hostId, ...hostIdsBehindGateway(hostId)]) {
      stopHostForwards(id)
      sftpForceDisconnect(id)
      // What was read of it may describe another machine now.
      forgetSpecs(id)
    }
  }

  // The pooled sftp connection was opened with the old host, port, user, secret and gateway, so
  // a change to any of them (or deleting the host) must close it; the next use reconnects. The
  // login is compared as resolved (getHost), so linking, unlinking or switching a shared
  // credential counts too.
  ipcMain.handle('ssh:save', (_, host: SshHostInput) => {
    const prev = host.id ? getHost(host.id) : null
    // The gateway in force, not only the host's own field: moving to another group can change it.
    const prevJump = prev ? effectiveJumpKey(prev.id) : ''
    const res = saveHost(host)
    if (res.ok && prev) {
      const next = getHost(prev.id)
      if (!next || hostConnectionChanged(prev, next) || effectiveJumpKey(prev.id) !== prevJump) closeHostConnection(prev.id)
      else reconcileHostForwards(prev.id)
      // What was seen of its VPNs may no longer describe the profiles it has now.
      if (JSON.stringify(prev.vpns ?? []) !== JSON.stringify(next?.vpns ?? [])) forgetGatewayVpns(prev.id)
    }
    return res
  })

  /** Which gateway a host goes through right now, as a comparable string. */
  function effectiveJumpKey(hostId: string): string {
    const j = getJumpFor(hostId)
    return j.ok ? (j.jump?.id ?? '') : '!'
  }
  // A gateway other hosts still go through is refused by deleteHost, so nothing is closed then.
  ipcMain.handle('ssh:delete', (_, id: string) => {
    const res = deleteHost(id)
    if (res.ok) {
      // Its window, when it has one, goes with it.
      closeServerWindow(id)
      closeHostConnection(id)
      forgetGatewayVpns(id)
    }
    return res
  })
  // Shared credentials. A credential edit that changes the login (not elevation alone) closes
  // the pooled connection of every host linked to it, as a host edit does.
  ipcMain.handle('ssh:credentials-list', () => listCredentials())
  ipcMain.handle('ssh:credential-save', (_, cred: SshCredentialInput) => {
    const prev = cred && typeof cred.id === 'string' && cred.id ? getStoredCredential(cred.id) : null
    const res = saveCredential(cred)
    if (res.ok && prev) {
      const next = getStoredCredential(prev.id)
      if (!next || credentialConnectionChanged(prev, next)) {
        for (const hostId of hostIdsUsingCredential(prev.id)) closeHostConnection(hostId)
      }
    }
    return res
  })
  ipcMain.handle('ssh:credential-delete', (_, id: string) => deleteCredential(id))
  // Server groups. Changing the credential a group carries closes the pooled connection of
  // every host that inherits it; deleting a group closes those of the hosts that inherited
  // from it, which have no login left.
  ipcMain.handle('ssh:groups-list', () => listGroups())
  ipcMain.handle('ssh:group-save', (_, group: SshGroupInput) => {
    const prev = group && typeof group.id === 'string' && group.id ? getStoredGroup(group.id) : null
    const res = saveGroup(group)
    if (res.ok && prev) {
      const next = getStoredGroup(prev.id)
      if ((next?.credentialId ?? '') !== (prev.credentialId ?? '')) {
        for (const hostId of hostIdsInheritingGroup(prev.id)) closeHostConnection(hostId)
      }
      // A new gateway for the group: its servers that take it connect another way now.
      if ((next?.jumpHostId ?? '') !== (prev.jumpHostId ?? '')) {
        for (const hostId of hostIdsTakingGroupJumpOf(prev.id)) closeHostConnection(hostId)
      }
    }
    return res
  })
  ipcMain.handle('ssh:group-delete', (_, id: string) => {
    // Read before the delete moves them out: the servers that went through the group's gateway.
    const takers = getStoredGroup(id)?.jumpHostId ? hostIdsTakingGroupJumpOf(id) : []
    const res = deleteGroup(id)
    if (res.ok) {
      for (const hostId of new Set([...res.orphaned, ...takers])) closeHostConnection(hostId)
    }
    return res
  })
  // `explicit`: the Servers screen's Test buttons, not a status dot; a changed key the operator
  // refused earlier is asked about again (askAgainAboutHostKeys).
  ipcMain.handle('ssh:test', (_, id: string, explicit?: unknown) => {
    if (explicit === true && typeof id === 'string') askAgainAboutHostKeys(id)
    return testConnection(id)
  })
  ipcMain.handle('ssh:test-claude', (_, id: string, explicit?: unknown) => {
    if (explicit === true && typeof id === 'string') askAgainAboutHostKeys(id)
    return testClaude(id)
  })
  ipcMain.handle('ssh:secret-storage', () => secretStorageState())
  // Which secrets a host's terminal can use right now, counting a password typed at the connect
  // prompt for its live session. Flags only, for the terminal's buttons; never the values.
  ipcMain.handle('ssh:secret-flags', (_, hostId: unknown) => {
    const h = typeof hostId === 'string' ? getHostWithSessionSecrets(hostId) : null
    if (!h) return null
    const { hasPassword, hasPassphrase, hasElevation } = toPublicHost(h)
    return { hasPassword, hasPassphrase, hasElevation }
  })
  // Local port forwards (port-forwards.ts). Ids only cross here; main reads the forward from
  // the saved host. Starting may connect and so ask for a password: main window only, as for
  // the other prompts of a Remote Session.
  ipcMain.handle('ssh:forward-start', (e, hostId: unknown, forwardId: unknown) => {
    if (e.sender !== getMainWindow()?.webContents) return { ok: false, error: 'not allowed' }
    if (typeof hostId !== 'string' || typeof forwardId !== 'string') return { ok: false, error: 'bad request' }
    return startForward(hostId, forwardId)
  })
  ipcMain.handle('ssh:forward-stop', (_, hostId: unknown, forwardId: unknown) => {
    if (typeof hostId !== 'string' || typeof forwardId !== 'string') return { ok: false }
    return stopForward(hostId, forwardId)
  })
  ipcMain.handle('ssh:forwards-list', () => listActiveForwards())
  // The host's Remote Session has connected: its autoStart forwards start, once each.
  ipcMain.handle('ssh:forwards-autostart', (e, hostId: unknown) => {
    if (e.sender !== getMainWindow()?.webContents || typeof hostId !== 'string') return []
    return startAutoForwards(hostId)
  })
  setForwardsChangedSink((list) => send('ssh:forwards-changed', list))
  // VPNs on a gateway host (vpn-gateway.ts). Ids only cross here; main reads the profile from
  // the saved host. Up and down may connect the gateway and so ask for its password: main
  // window only, as for a tunnel. Status never asks. None of this reaches the ops agent.
  ipcMain.handle('vpn:status', (_, gatewayId: unknown, vpnId?: unknown) => vpnStatus(gatewayId, vpnId))
  ipcMain.handle('vpn:up', (e, gatewayId: unknown, vpnId: unknown) => {
    if (e.sender !== getMainWindow()?.webContents) return { ok: false, reason: 'failed', error: 'not allowed' }
    if (!labsActionAllowed(isLabsOn())) return { ok: false, reason: 'failed', error: t('main.labs.off') }
    return vpnSwitch(gatewayId, vpnId, 'up')
  })
  ipcMain.handle('vpn:down', (e, gatewayId: unknown, vpnId: unknown) => {
    if (e.sender !== getMainWindow()?.webContents) return { ok: false, reason: 'failed', error: 'not allowed' }
    if (!labsActionAllowed(isLabsOn())) return { ok: false, reason: 'failed', error: t('main.labs.off') }
    return vpnSwitch(gatewayId, vpnId, 'down')
  })
  ipcMain.handle('vpn:known', () => knownVpnStates())
  setVpnChangedSink((ev) => send('vpn:changed', ev))
  ipcMain.handle('ssh:keys-list', () => listSshKeys())
  // A passphrase, when given, encrypts the new private key; it never reaches a command line.
  ipcMain.handle('ssh:keys-generate', (_, name: string, comment?: string, passphrase?: string) => generateKey(name, comment, passphrase))
  // Trusted host keys (ssh-trust.ts): the list never carries a key blob. Forgetting one is a
  // trust change, so main window only, an exact store key, and recorded in the audit log.
  ipcMain.handle('ssh:trust-list', () => listTrustedKeys(listHosts()))
  ipcMain.handle('ssh:trust-forget', (e, storeKey: unknown) => {
    if (e.sender !== getMainWindow()?.webContents) return { ok: false, error: 'not allowed' }
    if (typeof storeKey !== 'string' || !storeKey) return { ok: false, error: 'bad request' }
    return forgetTrustedKey(storeKey, listHosts())
  })
  // A replaced or forgotten host key goes to the ops audit log as a line outside any run.
  setHostKeyAuditSink(async (change) => (await deps.getOpsLedger().append(hostKeyAuditEvent(change, deps.opsOperator()))).ok)
}
