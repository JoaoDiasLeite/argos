import { useEffect, useRef } from 'react'
import { ApprovalOpsContext, ApprovalRequest } from '../types'
import { plural } from '../../../shared/i18n'
import { describeOpsRequest } from '../lib/ops-approval'
import DiffView from './DiffView'
import CommandExplain from './CommandExplain'
import { useModalA11y } from '../hooks/useModalA11y'
import { useApprovalGuard } from '../hooks/useArmedAfter'
import { useT } from '../i18n'
import { modLabel } from '../lib/shortcuts'
import './ApprovalModal.css'

interface Props {
  request: ApprovalRequest
  onDecide: (allow: boolean) => void
  // "Deny and stop the run" - only offered when the caller wires it (ops requests).
  onStop?: () => void
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : v == null ? '' : String(v)
}

function OpsBody({ ops }: { ops: ApprovalOpsContext }) {
  const t = useT()
  const { lines, warning } = describeOpsRequest(ops, t)
  return (
    <div className="approval-ops">
      <div className="approval-ops-meta">
        <span>{t('ops.approval.modal.runbookMeta', { host: ops.hostName, address: ops.hostAddress, runbook: ops.runbook })}</span>
        <span className={`approval-ops-class ${ops.class}`}>{ops.class}</span>
      </div>
      {ops.title && <div className="approval-ops-title">{ops.title}</div>}
      {warning && <div className="approval-desc">{warning}</div>}
      {/* The model's own words, labelled as such: the command below is what decides. */}
      {ops.why && (
        <div className="approval-ops-why">
          <span className="approval-ops-why-label">{t('ops.approval.modal.why')}</span> {ops.why}
        </div>
      )}
      {lines.length > 0 &&
        (ops.tool === 'run' && ops.argv?.length ? (
          <CommandExplain argv={ops.argv}>
            <pre className="approval-ops-exec">{lines.join('\n')}</pre>
          </CommandExplain>
        ) : (
          <pre className="approval-ops-exec">{lines.join('\n')}</pre>
        ))}
      <div className="approval-ops-rule">{ops.rule ? ops.rule : t('ops.approval.modal.noRule')}</div>
      {ops.reason && <div className="approval-desc">{ops.reason}</div>}
      {ops.queuedBehind > 0 && (
        <div className="approval-ops-queue">
          {plural(t, 'ops.approval.modal.queued', ops.queuedBehind)}
        </div>
      )}
    </div>
  )
}

export default function ApprovalModal({ request, onDecide, onStop }: Props) {
  const t = useT()
  const { tool, input, ops } = request
  const dialogRef = useRef<HTMLDivElement>(null)
  // Esc is handled by the existing keydown handler (deny), so we pass escapeToClose: false
  // to avoid a double call. Focus trap + focus-restore still apply.
  useModalA11y(dialogRef, () => onDecide(false), { escapeToClose: false })

  // Keyboard: Ctrl/Cmd+Enter = allow, Esc = deny. Allow follows the shared arming rule (not
  // in the first moments, never from a held key), so a keystroke meant for the terminal
  // cannot approve it; the button is disabled for the same window. Deny is never delayed.
  const { armed, acceptAllow } = useApprovalGuard(request.approvalId)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        if (acceptAllow(e)) onDecide(true)
      }
      else if (e.key === 'Escape') onDecide(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onDecide, acceptAllow])

  const filePath = str(input.file_path || input.path)

  const renderBody = () => {
    if (ops) return <OpsBody ops={ops} />
    if (tool === 'RemoteRun') return <div className="approval-command">
      <p>{str(input.permissions)}</p>
      {/* Two separate <pre>s rather than one with an embedded "\n" — a template-literal
          "\n" inside JSX text renders as the two literal characters, not a line break,
          which used to run target and folder together on one line. Labelled because
          this is the one dialog standing between a headless remote run and the user's
          files, and a bare hostname next to a bare path invites mixing them up. */}
      <pre><strong>{t('ops.approval.modal.target')}</strong> {str(input.target)}</pre>
      <pre><strong>{t('ops.approval.modal.folder')}</strong> {str(input.folder)}</pre>
      <p>{str(input.prompt)}</p>
    </div>
    if (tool === 'Edit') {
      return <DiffView oldText={str(input.old_string)} newText={str(input.new_string)} filePath={filePath} />
    }
    if (tool === 'MultiEdit' && Array.isArray(input.edits)) {
      return (
        <div className="approval-multi">
          {(input.edits as { old_string?: string; new_string?: string }[]).map((e, i) => (
            <div key={i} className="approval-multi-item">
              <div className="approval-multi-label">{t('ops.approval.modal.editN', { n: i + 1 })}</div>
              <DiffView oldText={str(e.old_string)} newText={str(e.new_string)} filePath={filePath} />
            </div>
          ))}
        </div>
      )
    }
    if (tool === 'Write') {
      return <DiffView oldText="" newText={str(input.content)} filePath={filePath} />
    }
    if (tool === 'Bash') {
      return (
        <div className="approval-command">
          <pre>{str(input.command)}</pre>
          {input.description ? <div className="approval-desc">{str(input.description)}</div> : null}
        </div>
      )
    }
    return <pre className="approval-json">{JSON.stringify(input, null, 2)}</pre>
  }

  const verb = ops ? describeOpsRequest(ops, t).verb :
    tool === 'RemoteRun' ? t('ops.approval.modal.verbRemoteRun') : tool === 'Bash' ? t('ops.approval.modal.verbBash') : tool === 'Write' ? t('ops.approval.modal.verbWrite') : t('ops.approval.modal.verbTool')

  return (
    <div className="modal-backdrop">
      <div
        className="modal approval-modal"
        role="dialog"
        aria-modal
        aria-labelledby={`approval-${request.approvalId}`}
        tabIndex={-1}
        ref={dialogRef}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h3 id={`approval-${request.approvalId}`}>
            <span className="approval-tool">{tool}</span> {t('ops.approval.modal.wantsTo', { verb })}
          </h3>
        </div>
        {!ops && filePath && <div className="approval-path">{filePath}</div>}
        <div className="approval-body">{renderBody()}</div>
        <div className="modal-footer approval-footer">
          <span className="help approval-keys">{t('ops.approval.modal.keys', { allow: modLabel('Enter') })}</span>
          {ops && onStop && (
            <button className="btn-text danger" onClick={onStop}>
              {t('ops.approval.modal.denyStop')}
            </button>
          )}
          <button className="btn-ghost" onClick={() => onDecide(false)}>{t('ops.approval.modal.deny')}</button>
          <button className="btn-primary" disabled={!armed} onClick={() => { if (acceptAllow()) onDecide(true) }}>{t('ops.approval.modal.allowOnce')}</button>
        </div>
      </div>
    </div>
  )
}
