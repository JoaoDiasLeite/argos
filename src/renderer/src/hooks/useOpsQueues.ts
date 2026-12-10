import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  ApprovalRequest,
  HostSecretRequest,
  OpsOperatorRequest,
  OpsRunListItem,
  OpsSecretRequest
} from '../types'
import { mergeById } from '../lib/merge-by-id'
import { seedQueue } from '../lib/seed-merge-pure'

/**
 * What ops runs and connecting sessions wait on from the operator, held for the whole
 * window: approvals, masked secret prompts, ask_operator requests, and today's finished
 * runs for Home. Each queue is fed by its push channel and re-seeded from main on mount.
 */
export function useOpsQueues() {
  // Ids resolved since the window started listening: a request answered, cancelled or
  // resolved elsewhere. The re-seed from main (`ops:pending`) is a snapshot taken before
  // that, and its reply must not put them back. Ids are unique, so this is never pruned;
  // it holds a few short strings per request.
  const resolvedRef = useRef<Set<string>>(new Set())
  const markResolved = (...ids: string[]) => {
    for (const id of ids) resolvedRef.current.add(id)
  }
  const [approvalQueue, setApprovalQueue] = useState<ApprovalRequest[]>([])
  // Masked secret prompts, answered one at a time (head of the queue): sudo passwords from ops
  // runs, and the secrets a connecting Remote Session asks for (`source: 'host'`). Each goes
  // back on its own channel.
  const [secretQueue, setSecretQueue] = useState<(OpsSecretRequest | HostSecretRequest)[]>([])
  useEffect(() => {
    const bySecretId = (r: OpsSecretRequest | HostSecretRequest): string => r.requestId
    const isResolved = (r: OpsSecretRequest | HostSecretRequest): boolean => resolvedRef.current.has(r.requestId)
    const off = window.electronAPI.onOpsSecretRequest((req) => setSecretQueue((q) => mergeById(q, [req], bySecretId)))
    const offHost = window.electronAPI.onHostSecretRequest((req) => setSecretQueue((q) => mergeById(q, [req], bySecretId)))
    // Main stopped waiting (the session was closed while connecting): the prompt goes too.
    const offCancel = window.electronAPI.onHostSecretCancel(({ requestId }) => {
      markResolved(requestId)
      setSecretQueue((q) => q.filter((r) => r.requestId !== requestId))
    })
    // A reload lost the queue: pull back what main still waits on (a push can race it).
    window.electronAPI
      .opsPending()
      .then((p) =>
        setSecretQueue((q) =>
          seedQueue(seedQueue(q, p.secrets, bySecretId, isResolved), p.hostSecrets ?? [], bySecretId, isResolved)
        )
      )
      .catch(() => undefined)
    return () => {
      off()
      offHost()
      offCancel()
    }
  }, [])
  const answerSecret = (request: OpsSecretRequest | HostSecretRequest, value: string | null, save: boolean) => {
    const { requestId } = request
    markResolved(requestId)
    if ('source' in request && request.source === 'host') {
      void window.electronAPI.respondHostSecret({ requestId, value, save })
    } else {
      void window.electronAPI.respondOpsSecret({ requestId, value })
    }
    setSecretQueue((q) => q.filter((r) => r.requestId !== requestId))
  }
  // The model's ask_operator requests: a command for the operator to run in their own
  // session, answered on a card in that terminal's activity column. Held here, like the
  // approvals, so one that arrives while its workspace is not on screen waits for it. A
  // request goes when the operator answers it, or when the ledger shows its answer (a
  // stopped run answers it as declined).
  const [operatorRequests, setOperatorRequests] = useState<OpsOperatorRequest[]>([])
  // A request is resolved by its own id (answered here) or by the ledger's run and ask id.
  const operatorAskKey = (runId: unknown, askId: unknown): string => `ask:${String(runId)}:${String(askId)}`
  const isOperatorResolved = (r: OpsOperatorRequest): boolean =>
    resolvedRef.current.has(r.requestId) || resolvedRef.current.has(operatorAskKey(r.runId, r.askId))
  useEffect(() => {
    const byOperatorId = (r: OpsOperatorRequest): string => r.requestId
    const off = window.electronAPI.onOpsOperatorRequest((req) => setOperatorRequests((q) => mergeById(q, [req], byOperatorId)))
    window.electronAPI
      .opsPending()
      .then((p) => setOperatorRequests((q) => seedQueue(q, p.operatorAsks, byOperatorId, isOperatorResolved)))
      .catch(() => undefined)
    return off
  }, [])
  // Today's finished ops runs, for Home's "Earlier today": read on mount, again when a run ends.
  const [opsRunsToday, setOpsRunsToday] = useState<OpsRunListItem[]>([])
  useEffect(() => {
    const load = () =>
      window.electronAPI
        .opsRuns({ limit: 30 })
        .then((r) => {
          if (!r.ok) return
          const today = new Date().toDateString()
          setOpsRunsToday(r.runs.filter((x) => x.endedAt && new Date(x.startedAt).toDateString() === today))
        })
        .catch(() => undefined)
    void load()
    return window.electronAPI.onOpsEvent((data) => {
      if (data?.line?.event?.kind === 'run.end') void load()
    })
  }, [])
  useEffect(
    () =>
      window.electronAPI.onOpsEvent((data) => {
        const e = data?.line?.event
        if (e?.kind !== 'operator.answered' || typeof e.askId !== 'string') return
        markResolved(operatorAskKey(e.runId, e.askId))
        const done = (r: OpsOperatorRequest) => r.askId === e.askId && r.runId === e.runId
        setOperatorRequests((q) => (q.some(done) ? q.filter((r) => !done(r)) : q))
      }),
    []
  )
  const answerOperator = useCallback((requestId: string, output: string | null) => {
    markResolved(requestId)
    void window.electronAPI.opsOperatorResponse({ requestId, output })
    setOperatorRequests((q) => q.filter((r) => r.requestId !== requestId))
  }, [])
  // When each approvalId entered the queue, for Home's "since" — ApprovalRequest itself
  // carries no timestamp, and reading Date.now() at render time would restart the count
  // on every re-render instead of showing how long it has actually been pending.
  const approvalSinceRef = useRef<Map<string, number>>(new Map())

  // Approval listeners — the queue is fed by ops runs (the gate in main), never by a chat.
  useEffect(() => {
    const byApprovalId = (r: ApprovalRequest): string => r.approvalId
    const offApproval = window.electronAPI.onApprovalRequest((data: ApprovalRequest) => {
      if (!approvalSinceRef.current.has(data.approvalId)) approvalSinceRef.current.set(data.approvalId, Date.now())
      setApprovalQueue((prev) => mergeById(prev, [data], byApprovalId))
    })
    // A reload lost the queue while the runs kept waiting: pull back what main still holds.
    // The wait is timed from now; the original request time did not survive the reload.
    window.electronAPI
      .opsPending()
      .then((p) => {
        for (const r of p.approvals) {
          if (resolvedRef.current.has(r.approvalId)) continue
          if (!approvalSinceRef.current.has(r.approvalId)) approvalSinceRef.current.set(r.approvalId, Date.now())
        }
        setApprovalQueue((prev) => seedQueue(prev, p.approvals, byApprovalId, (r) => resolvedRef.current.has(r.approvalId)))
      })
      .catch(() => undefined)

    // An approval answered elsewhere (e.g. the always-on-top toast while this
    // window was hidden) — drop it here so the modal doesn't linger unanswered.
    const offResolved = window.electronAPI.onApprovalResolved((approvalId: string) => {
      markResolved(approvalId)
      approvalSinceRef.current.delete(approvalId)
      setApprovalQueue((prev) => prev.filter((r) => r.approvalId !== approvalId))
    })

    return () => {
      offApproval()
      offResolved()
    }
  }, [])

  // Answer a specific queued approval by id: send the response, prune it from the
  // queue. Used by the approval modal and the Ops workspace's activity column.
  // `skipSteps`: an ops plan approved without those steps (0-based into its planSteps).
  const respondApprovalById = (approvalId: string, allow: boolean, skipSteps?: number[]) => {
    const req = approvalQueue.find((r) => r.approvalId === approvalId)
    if (!req) return
    markResolved(approvalId)
    window.electronAPI.respondApproval({ approvalId, allow, ...(allow && skipSteps?.length ? { skipSteps } : {}) })
    approvalSinceRef.current.delete(approvalId)
    setApprovalQueue((prev) => prev.filter((r) => r.approvalId !== approvalId))
  }

  // Ops calls only: deny this call and stop the whole run (main aborts the turn).
  const respondApprovalStopById = (approvalId: string) => {
    const req = approvalQueue.find((r) => r.approvalId === approvalId)
    if (!req) return
    markResolved(approvalId)
    window.electronAPI.respondApproval({ approvalId, allow: false, stop: true })
    approvalSinceRef.current.delete(approvalId)
    setApprovalQueue((prev) => prev.filter((r) => r.approvalId !== approvalId))
  }

  return {
    approvalQueue,
    approvalSinceRef,
    respondApprovalById,
    respondApprovalStopById,
    secretQueue,
    answerSecret,
    operatorRequests,
    answerOperator,
    opsRunsToday
  }
}
