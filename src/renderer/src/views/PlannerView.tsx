import { useEffect, useMemo, useRef, useState } from 'react'
import { plural, type MessageKey, type TFunction } from '../../../shared/i18n'
import { useLanguage, useT } from '../i18n'
import { modLabel } from '../lib/shortcuts'
import { WeekPlan, PlannerTask, WeeklyPriority, Effort, PlannerAssistMode, CCAccountStatus, ModelInfo, SavedReview, ProviderAccountStatus } from '../types'
import ModelPicker from '../components/ModelPicker'
import AccountPicker from '../components/AccountPicker'
import Sheet from '../components/Sheet'
import LoadError from '../components/LoadError'
import { loadErrorCause } from '../lib/load-error-pure'
import { stopsWhenClosed, withReflection } from '../lib/planner-assist-pure'
import { ModelRuns } from '../lib/model-runs-pure'
import { useDebouncedSaver } from '../hooks/useDebouncedSaver'
import { cleanPlannerTitle, withPlannerTask } from '../../../shared/assistant-planner'
import { TODO_TITLE_MAX } from '../../../shared/assistant-todo'
import SprintBoard, { PlannerModeToggle, PlannerMode } from './SprintBoard'
import './views.css'
import './PlannerView.css'

interface PlannerProps {
  accounts: CCAccountStatus[]
  models: ModelInfo[]
  defaultModel: string
  defaultAccountId: string
  /** Codex/Gemini accounts + their defaults — forwarded to the sprint board's cross-provider
   *  "Run with" selector (the Week-mode AssistDrawer stays Claude-only). */
  codexAccounts: ProviderAccountStatus[]
  geminiAccounts: ProviderAccountStatus[]
  codexDefaultAccountId: string
  geminiDefaultAccountId: string
  /** Settings -> General "Show the weekly planner". Off, the Planner is the sprint board
   *  alone: no Week | Sprint toggle, and a saved 'week' mode is ignored. */
  showWeek: boolean
  onRunTask?: (task: PlannerTask) => void
  /** Open a light chat seeded with the given context (used by the sprint standup). */
  onStandupChat?: (context: string, opener: string, name: string) => void
  streaming?: boolean
}

const DAY_SHORT_KEYS: MessageKey[] = [
  'planner.day.short.mon',
  'planner.day.short.tue',
  'planner.day.short.wed',
  'planner.day.short.thu',
  'planner.day.short.fri',
  'planner.day.short.sat',
  'planner.day.short.sun'
]
/** The short weekday name for a 0-based Monday-first index, or undefined out of range. */
const dayShort = (t: TFunction, i: number): string | undefined => {
  const key = DAY_SHORT_KEYS[i]
  return key ? t(key) : undefined
}
// Priorities are neutral chips told apart by their titles; `WeeklyPriority.color` stays in
// the stored shape for older weeks but is no longer written or drawn.
const NO_COLOR = ''
const EFFORTS: Effort[] = ['light', 'medium', 'deep']

// Start screen copy for the modes that run on demand (no notes/image needed first).
const START_HINTS: Record<PlannerAssistMode, MessageKey> = {
  review: 'planner.assist.hint.review',
  reflect: 'planner.assist.hint.reflect',
  rebalance: 'planner.assist.hint.rebalance',
  draft: 'planner.assist.hint.draft',
  import: 'planner.assist.hint.import'
}
const START_LABELS: Record<PlannerAssistMode, MessageKey> = {
  review: 'planner.assist.start.review',
  reflect: 'planner.assist.start.reflect',
  rebalance: 'planner.assist.start.rebalance',
  draft: 'planner.assist.start.draft',
  import: 'planner.assist.start.import'
}
const EFFORT_TAG_KEYS: Record<Effort, MessageKey> = {
  light: 'planner.effort.tag.light',
  medium: 'planner.effort.tag.medium',
  deep: 'planner.effort.tag.deep'
}
const EFFORT_OPTION_KEYS: Record<Effort, MessageKey> = {
  light: 'planner.effort.option.light',
  medium: 'planner.effort.option.medium',
  deep: 'planner.effort.option.deep'
}
const EFFORT_WEIGHT: Record<Effort, number> = { light: 1, medium: 2, deep: 3 }

// ─── Date helpers (all local time — never round-trip through UTC) ──────────────
const pad = (n: number) => String(n).padStart(2, '0')
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
function parseYmd(s: string): Date {
  const [y, m, d] = s.split('-').map(Number)
  return new Date(y, m - 1, d)
}
function mondayOf(d: Date): string {
  const x = new Date(d)
  const offset = (x.getDay() + 6) % 7 // Sun=0 -> 6, Mon=1 -> 0 …
  x.setDate(x.getDate() - offset)
  x.setHours(0, 0, 0, 0)
  return ymd(x)
}
function addDays(weekStart: string, n: number): Date {
  const d = parseYmd(weekStart)
  d.setDate(d.getDate() + n)
  return d
}
function shiftWeek(weekStart: string, weeks: number): string {
  const d = parseYmd(weekStart)
  d.setDate(d.getDate() + weeks * 7)
  return ymd(d)
}
const uid = () => (crypto?.randomUUID ? crypto.randomUUID() : `id-${Date.now()}-${Math.round(Math.random() * 1e6)}`)

const emptyWeek = (weekStart: string): WeekPlan => ({
  weekStart,
  intention: '',
  priorities: [],
  tasks: [],
  reflection: '',
  createdAt: Date.now(),
  updatedAt: Date.now()
})

export default function PlannerView({
  accounts,
  models,
  defaultModel,
  defaultAccountId,
  codexAccounts,
  geminiAccounts,
  codexDefaultAccountId,
  geminiDefaultAccountId,
  showWeek,
  onRunTask,
  onStandupChat,
  streaming
}: PlannerProps) {
  const t = useT()
  const { locale } = useLanguage()
  // Week planner vs. sprint board — persisted so the Planner reopens where you left it.
  // A saved 'backlog' is from the board removed in 2.0.0 and lands on the sprint board.
  const [savedMode, setMode] = useState<PlannerMode>(() => {
    const saved = localStorage.getItem('planner.mode')
    return saved === 'sprint' || saved === 'backlog' ? 'sprint' : 'week'
  })
  const mode: PlannerMode = showWeek ? savedMode : 'sprint'
  const changeMode = (m: PlannerMode) => {
    setMode(m)
    localStorage.setItem('planner.mode', m)
  }
  const [weekStart, setWeekStart] = useState(() => mondayOf(new Date()))
  // Which assist run is the latest: an earlier one answering late shows nothing.
  const assistSeqRef = useRef(0)
  const [week, setWeek] = useState<WeekPlan>(() => emptyWeek(mondayOf(new Date())))
  // Read when an assist run answers, which can be after the planner has moved to another week.
  const weekRef = useRef(week)
  weekRef.current = week
  const [loading, setLoading] = useState(true)
  // Why the week could not be read (null: it could). While set, nothing on screen is the
  // week, so nothing is shown or edited: a save would replace the file that could not be read.
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadTick, setLoadTick] = useState(0)
  const [drag, setDrag] = useState<string | null>(null)
  const [newPriority, setNewPriority] = useState('')
  const [showWeekend, setShowWeekend] = useState(() => localStorage.getItem('planner.showWeekend') !== 'false')
  // Per-run account/model for Claude assist (defaults to the app defaults).
  const [runAccountId, setRunAccountId] = useState<string | undefined>(undefined)
  const [runModel, setRunModel] = useState<string | undefined>(undefined)

  // Claude assist state
  const [assistMode, setAssistMode] = useState<PlannerAssistMode | null>(null)
  const [assistBusy, setAssistBusy] = useState(false)
  const [assistResult, setAssistResult] = useState<any>(null)
  const [assistError, setAssistError] = useState<string | null>(null)
  const [notes, setNotes] = useState('')
  const [needNotes, setNeedNotes] = useState(false)
  const [needImage, setNeedImage] = useState(false)
  const [image, setImage] = useState<{ mediaType: string; data: string; preview: string } | null>(null)
  // The assist run the Cancel button stops, and the runs the user stopped (their answers are dropped).
  const [assistRuns] = useState(() => new ModelRuns())
  const assistRunIdRef = useRef<string | null>(null)
  // The mode of that run, which decides whether closing the drawer stops it.
  const assistRunModeRef = useRef<PlannerAssistMode | null>(null)
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null)

  const [saveError, setSaveError] = useState(false)
  // One pending save per week; flushed (not dropped) on unmount and when the window hides.
  const saver = useDebouncedSaver<WeekPlan>({
    delay: 400,
    save: (w) => window.electronAPI.plannerSave(w),
    onResult: (e) => setSaveError(e !== null)
  })
  const todayYmd = ymd(new Date())

  // Briefly highlight a freshly-saved review and scroll it into view.
  const [flashReviewId, setFlashReviewId] = useState<string | null>(null)
  useEffect(() => {
    if (!flashReviewId) return
    const el = document.querySelector(`[data-review-id="${flashReviewId}"]`)
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    const t = setTimeout(() => setFlashReviewId(null), 2600)
    return () => clearTimeout(t)
  }, [flashReviewId])

  // Load when the visible week changes (and on Retry).
  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setLoadError(null)
    window.electronAPI.plannerGet(weekStart).then(
      (w) => {
        if (cancelled) return
        setWeek(w ?? emptyWeek(weekStart))
        setLoading(false)
      },
      (e) => {
        if (cancelled) return
        setLoadError(loadErrorCause(e))
        setLoading(false)
      }
    )
    return () => {
      cancelled = true
    }
  }, [weekStart, loadTick])

  // Main changed the week on screen itself (a Planner card of Argos, confirmed in the small
  // window while this one shows the Planner): what is on screen is older, and a save of it
  // would write over the change. A pending save is dropped and the week read again.
  useEffect(() => {
    let cancelled = false
    const off = window.electronAPI.onPlannerChanged((changed) => {
      if (changed !== weekStart) return
      saver.discard(changed)
      void window.electronAPI.plannerGet(changed).then(
        (w) => {
          if (!cancelled && w) setWeek(w)
        },
        (e) => {
          if (!cancelled) setLoadError(loadErrorCause(e))
        }
      )
    })
    return () => {
      cancelled = true
      off()
    }
  }, [weekStart, saver])

  // Debounced persistence on every mutation.
  const mutate = (fn: (w: WeekPlan) => WeekPlan) => {
    setWeek((prev) => {
      const next = fn(prev)
      saver.schedule(next.weekStart, next)
      return next
    })
  }

  // ─── Mutations ───────────────────────────────────────────────────────────
  // The same edit a confirmed Planner card of Argos makes (src/shared/assistant-planner.ts).
  const addTask = (day: number | null, title: string) => {
    // A title typed here is never refused for its length (Argos's card refuses, the user can
    // shorten it there); cut it to the shared limit so the shared edit accepts it.
    const clipped = title.slice(0, TODO_TITLE_MAX)
    if (!cleanPlannerTitle(clipped)) return
    mutate((w) => withPlannerTask(w, { title: clipped, day }, uid()) ?? w)
  }
  const updateTask = (id: string, patch: Partial<PlannerTask>) =>
    mutate((w) => ({ ...w, tasks: w.tasks.map((t) => (t.id === id ? { ...t, ...patch } : t)) }))
  const deleteTask = (id: string) => mutate((w) => ({ ...w, tasks: w.tasks.filter((t) => t.id !== id) }))

  // Move a task to a day at a specific index (Trello-style reorder). Order within a day is
  // the global array order filtered by day, so we re-thread the array around the target.
  const moveTask = (dragId: string, targetDay: number | null, targetIndex: number) => {
    mutate((w) => {
      const dragged = w.tasks.find((t) => t.id === dragId)
      if (!dragged) return w
      const without = w.tasks.filter((t) => t.id !== dragId)
      const dayItems = without.filter((t) => t.day === targetDay)
      const idx = Math.max(0, Math.min(targetIndex, dayItems.length))
      const before = dayItems[idx] ?? null
      const moved = { ...dragged, day: targetDay }
      const result: PlannerTask[] = []
      let inserted = false
      for (const t of without) {
        if (!inserted && before && t.id === before.id) {
          result.push(moved)
          inserted = true
        }
        result.push(t)
      }
      if (!inserted) result.push(moved)
      return { ...w, tasks: result }
    })
  }

  // Check/uncheck every task in a day (header select-all).
  const toggleDay = (day: number) =>
    mutate((w) => {
      const items = w.tasks.filter((t) => t.day === day)
      if (items.length === 0) return w
      const allDone = items.every((t) => t.done)
      return { ...w, tasks: w.tasks.map((t) => (t.day === day ? { ...t, done: !allDone } : t)) }
    })

  const addPriority = (title: string) => {
    const t = title.trim()
    if (!t) return
    mutate((w) => ({
      ...w,
      priorities: [
        ...w.priorities,
        { id: uid(), title: t, color: NO_COLOR }
      ]
    }))
    setNewPriority('')
  }
  const removePriority = (id: string) =>
    mutate((w) => ({
      ...w,
      priorities: w.priorities.filter((p) => p.id !== id),
      tasks: w.tasks.map((t) => (t.priorityId === id ? { ...t, priorityId: null } : t))
    }))

  // ─── Claude assist ───────────────────────────────────────────────────────
  const runAssist = async (
    mode: PlannerAssistMode,
    withNotes?: string,
    images?: { mediaType: string; data: string }[]
  ) => {
    setAssistMode(mode)
    setAssistResult(null)
    setAssistError(null)
    setNeedNotes(false)
    setNeedImage(false)
    setAssistBusy(true)
    // The run takes seconds, and the drawer can be closed (which stops any run but a
    // reflection) and the planner moved to another week, or another run started, before it
    // answers. Its result is shown only while it is still the latest run, and a reflection
    // goes to the week it read, wherever that is now.
    const seq = ++assistSeqRef.current
    const forWeek = week.weekStart
    const runId = assistRuns.begin()
    assistRunIdRef.current = runId
    assistRunModeRef.current = mode
    const res = await window.electronAPI.plannerAssist({
      mode,
      week,
      notes: withNotes,
      images,
      model: runModel ?? defaultModel,
      accountId: runAccountId ?? defaultAccountId,
      runId
    })
    // Stopped by the user: the drawer went back already, and nothing of this run is written.
    if (!assistRuns.settle(runId)) return
    if (assistRunIdRef.current === runId) assistRunIdRef.current = null
    const latest = seq === assistSeqRef.current
    if (latest) setAssistBusy(false)
    if (res.cancelled) return
    if (!res.ok) {
      if (latest) setAssistError(res.error || t('planner.assist.error.generic'))
      return
    }
    if (latest) setAssistResult(res.data)
    if (mode === 'reflect' && res.data && typeof (res.data as any).summary === 'string') {
      const summary: string = (res.data as any).summary
      if (weekRef.current.weekStart === forWeek) {
        mutate((w) => withReflection(w, forWeek, summary) ?? w)
      } else {
        // That week is no longer on screen: read it again (after any edit still waiting to
        // be saved) and save it with the reflection, rather than write it into this one.
        saver.flush(forWeek)
        void window.electronAPI
          .plannerGet(forWeek)
          .then((w) => {
            const next = withReflection(w ?? emptyWeek(forWeek), forWeek, summary)
            return next ? window.electronAPI.plannerSave(next) : undefined
          })
          .catch(() => setSaveError(true))
      }
    }
  }

  // Stop the run in flight: the drawer goes back to where Start was pressed (the notes or
  // the image still there), with no error, and main stops the model.
  const cancelAssist = () => {
    const runId = assistRunIdRef.current
    if (!assistRuns.cancel(runId)) return
    assistRunIdRef.current = null
    ++assistSeqRef.current
    setAssistBusy(false)
    setNeedNotes(assistMode === 'draft')
    setNeedImage(assistMode === 'import')
    void window.electronAPI.plannerCancel(runId!).catch(() => {})
  }

  // Closing the drawer (its X, Esc, a click outside) stops the run in flight unless it is
  // a reflection, which is saved to its week wherever the planner is when it answers.
  const dismissAssist = () => {
    const mode = assistRunModeRef.current
    if (assistRunIdRef.current && mode && stopsWhenClosed(mode)) cancelAssist()
    closeAssist()
  }

  // Leaving the planner does the same for a run still in flight.
  useEffect(
    () => () => {
      const runId = assistRunIdRef.current
      const mode = assistRunModeRef.current
      if (!runId || !mode || !stopsWhenClosed(mode) || !assistRuns.cancel(runId)) return
      void window.electronAPI.plannerCancel(runId).catch(() => {})
    },
    [assistRuns]
  )

  // Open the drawer for any mode WITHOUT running — the user picks account/model and then
  // presses Start (draft collects notes, import collects an image first).
  const startAssist = (mode: PlannerAssistMode) => {
    setNotes('')
    setImage(null)
    setAssistMode(mode)
    setAssistResult(null)
    setAssistError(null)
    setNeedNotes(mode === 'draft')
    setNeedImage(mode === 'import')
  }

  const applyDraft = (data: any) => {
    const priorities: WeeklyPriority[] = (data.priorities ?? []).map((p: any) => ({
      id: uid(),
      title: String(p.title ?? p),
      color: NO_COLOR
    }))
    const byTitle = new Map(priorities.map((p) => [p.title.toLowerCase(), p.id]))
    const tasks: PlannerTask[] = (data.tasks ?? []).map((t: any) => ({
      id: uid(),
      title: String(t.title ?? ''),
      day: typeof t.day === 'number' && t.day >= 0 && t.day <= 6 ? t.day : null,
      done: false,
      effort: EFFORTS.includes(t.effort) ? t.effort : 'medium',
      timeOfDay: t.timeOfDay || null,
      endTime: t.endTime || null,
      durationMin: typeof t.durationMin === 'number' ? t.durationMin : null,
      priorityId: t.priorityTitle ? byTitle.get(String(t.priorityTitle).toLowerCase()) ?? null : null
    }))
    mutate((w) => ({ ...w, intention: data.intention || w.intention, priorities, tasks }))
    closeAssist()
  }

  const applyRebalance = (data: any) => {
    const moves: { id: string; day: number | null }[] = (data.moves ?? []).filter((m: any) => m && m.id)
    mutate((w) => ({
      ...w,
      tasks: w.tasks.map((t) => {
        const mv = moves.find((m) => m.id === t.id)
        if (!mv) return t
        const day = mv.day === null || (typeof mv.day === 'number' && mv.day >= 0 && mv.day <= 6) ? mv.day : t.day
        return { ...t, day }
      })
    }))
    closeAssist()
  }

  const saveReview = (mode: 'review' | 'reflect', data: any) => {
    const review: SavedReview = {
      id: uid(),
      createdAt: Date.now(),
      mode,
      model: runModel ?? defaultModel,
      score: typeof data.score === 'number' ? data.score : null,
      summary: typeof data.summary === 'string' ? data.summary : undefined,
      warnings: Array.isArray(data.warnings) ? data.warnings : undefined,
      suggestions: Array.isArray(data.suggestions) ? data.suggestions : undefined,
      wins: Array.isArray(data.wins) ? data.wins : undefined,
      misses: Array.isArray(data.misses) ? data.misses : undefined,
      adjustments: Array.isArray(data.adjustments) ? data.adjustments : undefined
    }
    mutate((w) => ({ ...w, reviews: [review, ...(w.reviews ?? [])] }))
    // Close the drawer and draw the eye to the saved card.
    closeAssist()
    setFlashReviewId(review.id)
  }
  const deleteReview = (id: string) =>
    mutate((w) => ({ ...w, reviews: (w.reviews ?? []).filter((rv) => rv.id !== id) }))

  const closeAssist = () => {
    setAssistMode(null)
    setAssistResult(null)
    setAssistError(null)
    setNeedNotes(false)
    setNeedImage(false)
    setImage(null)
  }

  // ─── Derived ─────────────────────────────────────────────────────────────
  const stats = useMemo(() => {
    const scheduled = week.tasks.filter((t) => t.day !== null)
    const done = scheduled.filter((t) => t.done).length
    const load = Array.from({ length: 7 }, (_, d) =>
      week.tasks.filter((t) => t.day === d).reduce((s, t) => s + (t.effort ? EFFORT_WEIGHT[t.effort] : 1), 0)
    )
    const maxLoad = Math.max(...load, 1)
    const deep = scheduled.filter((t) => t.effort === 'deep').length
    const busiest = load.reduce((best, v, i) => (v > load[best] ? i : best), 0)
    const pct = scheduled.length ? Math.round((done / scheduled.length) * 100) : 0
    return { total: scheduled.length, done, load, maxLoad, deep, busiest, pct }
  }, [week])

  const priorityById = (id?: string | null) => week.priorities.find((p) => p.id === id)
  const backlog = week.tasks.filter((t) => t.day === null)

  const rangeLabel = `${addDays(weekStart, 0).toLocaleDateString(locale, { month: 'short', day: 'numeric' })} – ${addDays(
    weekStart,
    6
  ).toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric' })}`

  // Sprint mode hands off entirely to the Scrum board (it owns its own header + toggle).
  if (mode === 'sprint') {
    return (
      <SprintBoard
        mode={mode}
        onMode={showWeek ? changeMode : undefined}
        accounts={accounts}
        models={models}
        defaultModel={defaultModel}
        defaultAccountId={defaultAccountId}
        codexAccounts={codexAccounts}
        geminiAccounts={geminiAccounts}
        codexDefaultAccountId={codexDefaultAccountId}
        geminiDefaultAccountId={geminiDefaultAccountId}
        onStandupChat={onStandupChat}
      />
    )
  }

  return (
    <div className="view">
      <div className="view-header planner-header">
        <div className="planner-title-wrap">
          <PlannerModeToggle mode={mode} onMode={changeMode} />
          <div>
            <h1>{t('planner.title')}</h1>
            <p className="view-sub">
              {t('planner.header.weekOf', { range: rangeLabel })}
              {stats.total > 0 && (
                <>
                  {' · '}
                  {t('planner.header.progress', { done: stats.done, total: stats.total })}
                </>
              )}
            </p>
          </div>
        </div>
        {saveError && <p className="sb-error" role="alert">{t('planner.saveFailed')}</p>}
        <div className="planner-header-actions">
          <div className="week-nav">
            <button
              className="btn-ghost planner-icon-btn"
              title={t('planner.header.prevWeek')}
              aria-label={t('planner.header.prevWeek')}
              onClick={() => setWeekStart((w) => shiftWeek(w, -1))}
            >
              <ChevronIcon dir="left" />
            </button>
            <button className="btn-ghost" onClick={() => setWeekStart(mondayOf(new Date()))}>
              {t('planner.header.thisWeek')}
            </button>
            <button
              className="btn-ghost planner-icon-btn"
              title={t('planner.header.nextWeek')}
              aria-label={t('planner.header.nextWeek')}
              onClick={() => setWeekStart((w) => shiftWeek(w, 1))}
            >
              <ChevronIcon dir="right" />
            </button>
          </div>
          <div className="seg-control week-span" title={t('planner.header.spanTitle')}>
            {([
              [false, t('planner.header.workWeekShort'), t('planner.header.workWeekTip')],
              [true, t('planner.header.fullWeekShort'), t('planner.header.fullWeekTip')]
            ] as const).map(([wk, label, tip]) => (
              <button
                key={label}
                className={showWeekend === wk ? 'on' : ''}
                title={tip}
                onClick={() => {
                  setShowWeekend(wk)
                  localStorage.setItem('planner.showWeekend', String(wk))
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="assist-bar">
            <button className="btn-primary" onClick={() => startAssist('review')} disabled={assistBusy || loadError !== null}>
              <Spark /> {t('planner.assist.start.review')}
            </button>
            <button className="btn-ghost" onClick={() => startAssist('draft')} disabled={assistBusy || loadError !== null}>
              {t('planner.header.draft')}
            </button>
            <button className="btn-ghost" onClick={() => startAssist('import')} disabled={assistBusy || loadError !== null}>
              <ImageIcon /> {t('planner.header.importImage')}
            </button>
            <button className="btn-ghost" onClick={() => startAssist('rebalance')} disabled={assistBusy || loadError !== null || stats.total === 0}>
              {t('planner.header.rebalance')}
            </button>
            <button className="btn-ghost" onClick={() => startAssist('reflect')} disabled={assistBusy || loadError !== null || stats.total === 0}>
              {t('planner.header.reflect')}
            </button>
          </div>
        </div>
      </div>

      {loading ? (
        <div className="view-loading">
          <div className="view-spinner" />
          <span className="view-loading-text">{t('planner.loading')}</span>
        </div>
      ) : loadError !== null ? (
        <LoadError title={t('planner.loadFailed')} cause={loadError} onRetry={() => setLoadTick((n) => n + 1)} />
      ) : (
        <div className="view-scroll planner-scroll">
          {/* Summary strip */}
          <div className="planner-stats">
            <div className="stat-card">
              <div className="stat-body">
                <div className="stat-value">{stats.total}</div>
                <div className="stat-label">{t('planner.stats.scheduled')}</div>
              </div>
            </div>
            <div className="stat-card">
              <MiniRing pct={stats.pct} />
              <div className="stat-body">
                <div className="stat-value">
                  {stats.done}
                  <span className="stat-sub">/{stats.total || 0}</span>
                </div>
                <div className="stat-label">{t('planner.stats.completed')}</div>
              </div>
            </div>
            <div className="stat-card">
              <div className="stat-body">
                <div className="stat-value">{stats.deep}</div>
                <div className="stat-label">{t('planner.stats.deepBlocks')}</div>
              </div>
            </div>
            <div className="stat-card wide">
              <div className="stat-body">
                <div className="stat-label">{t('planner.stats.weekLoad')}</div>
                <div className="stat-spark">
                  {stats.load.slice(0, showWeekend ? 7 : 5).map((v, i) => (
                    <div
                      key={i}
                      className={`spark-bar ${i === stats.busiest && v > 0 ? 'peak' : ''}`}
                      style={{ height: `${Math.max(8, (v / stats.maxLoad) * 100)}%` }}
                      title={t('planner.stats.dayLoad', { day: dayShort(t, i) ?? '', load: v })}
                    >
                      <span>{(dayShort(t, i) ?? '')[0]}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Intention + priorities */}
          <div className="planner-top">
            <div className="planner-intention">
              <label className="planner-label">{t('planner.intention.label')}</label>
              <input
                className="text-input"
                placeholder={t('planner.intention.placeholder')}
                value={week.intention ?? ''}
                onChange={(e) => mutate((w) => ({ ...w, intention: e.target.value }))}
              />
            </div>
            <div className="planner-priorities">
              <label className="planner-label">{t('planner.priorities.label')}</label>
              <div className="priority-chips">
                {week.priorities.map((p) => (
                  <span className="chip priority-chip" key={p.id}>
                    {p.title}
                    <button
                      className="chip-x"
                      onClick={() => removePriority(p.id)}
                      title={t('planner.priorities.remove')}
                      aria-label={t('planner.priorities.removeNamed', { title: p.title })}
                    >
                      <XIcon size={12} />
                    </button>
                  </span>
                ))}
                {week.priorities.length < 6 && (
                  <input
                    className="priority-add"
                    placeholder={t('planner.priorities.add')}
                    value={newPriority}
                    onChange={(e) => setNewPriority(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') addPriority(newPriority)
                    }}
                    onBlur={() => newPriority.trim() && addPriority(newPriority)}
                  />
                )}
              </div>
            </div>
          </div>

          {/* Week board */}
          <div className={`planner-board ${showWeekend ? '' : 'work-week'}`}>
            {DAY_SHORT_KEYS.slice(0, showWeekend ? 7 : 5).map((_key, d) => {
              const dayDate = addDays(weekStart, d)
              const isToday = ymd(dayDate) === todayYmd
              const dayTasks = week.tasks.filter((t) => t.day === d)
              return (
                <DayColumn
                  key={d}
                  day={d}
                  name={dayShort(t, d) ?? ''}
                  date={dayDate.getDate()}
                  isToday={isToday}
                  isWeekend={d >= 5}
                  load={stats.load[d]}
                  maxLoad={stats.maxLoad}
                  tasks={dayTasks}
                  allDone={dayTasks.length > 0 && dayTasks.every((t) => t.done)}
                  priorityById={priorityById}
                  dragging={drag}
                  onDragStart={setDrag}
                  onDragEnd={() => setDrag(null)}
                  onMove={(id, index) => {
                    moveTask(id, d, index)
                    setDrag(null)
                  }}
                  onAdd={(title) => addTask(d, title)}
                  onToggle={(id, done) => updateTask(id, { done })}
                  onToggleDay={() => toggleDay(d)}
                  onOpenTask={setEditingTaskId}
                  onDelete={deleteTask}
                  onRunTask={onRunTask}
                  runDisabled={!!streaming}
                />
              )
            })}
          </div>

          {/* Backlog */}
          <div
            className={`planner-backlog ${drag ? 'droppable' : ''}`}
            onDragOver={(e) => drag && e.preventDefault()}
            onDrop={() => drag && (moveTask(drag, null, Number.MAX_SAFE_INTEGER), setDrag(null))}
          >
            <div className="backlog-head">
              <span className="planner-label">{t('planner.backlog.title')}</span>
              <span className="backlog-count">{backlog.length}</span>
            </div>
            <div className="backlog-tasks">
              {backlog.map((t) => (
                <TaskCard
                  key={t.id}
                  task={t}
                  priority={priorityById(t.priorityId)}
                  onDragStart={() => setDrag(t.id)}
                  onDragEnd={() => setDrag(null)}
                  onToggle={(done) => updateTask(t.id, { done })}
                  onDelete={() => deleteTask(t.id)}
                  onOpen={() => setEditingTaskId(t.id)}
                  onRun={onRunTask ? () => onRunTask(t) : undefined}
                  runDisabled={!!streaming}
                />
              ))}
              <AddTaskInline onAdd={(title) => addTask(null, title)} placeholder={t('planner.backlog.capture')} />
            </div>
          </div>

          {/* Saved reviews / reflections */}
          {week.reviews && week.reviews.length > 0 && (
            <div className="planner-reviews">
              <div className="backlog-head">
                <span className="planner-label">{t('planner.reviews.title')}</span>
                <span className="backlog-count">{week.reviews.length}</span>
              </div>
              <div className="reviews-list">
                {week.reviews.map((rv) => (
                  <ReviewCard
                    key={rv.id}
                    review={rv}
                    flash={flashReviewId === rv.id}
                    onDelete={() => deleteReview(rv.id)}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {assistMode && (
        <AssistDrawer
          mode={assistMode}
          busy={assistBusy}
          result={assistResult}
          error={assistError}
          needNotes={needNotes}
          notes={notes}
          setNotes={setNotes}
          onRunWithNotes={() => runAssist('draft', notes)}
          onStart={() => runAssist(assistMode)}
          onCancel={cancelAssist}
          needImage={needImage}
          image={image}
          setImage={setImage}
          onRunImage={() =>
            image && runAssist('import', undefined, [{ mediaType: image.mediaType, data: image.data }])
          }
          onApplyDraft={applyDraft}
          onApplyRebalance={applyRebalance}
          onSaveReview={saveReview}
          onClose={dismissAssist}
          priorityById={priorityById}
          tasksById={(id: string) => week.tasks.find((t) => t.id === id)}
          accounts={accounts}
          models={models}
          runAccountId={runAccountId ?? defaultAccountId}
          runModel={runModel ?? defaultModel}
          onPickAccount={setRunAccountId}
          onPickModel={setRunModel}
        />
      )}

      {editingTaskId &&
        (() => {
          const t = week.tasks.find((x) => x.id === editingTaskId)
          if (!t) return null
          return (
            <TaskModal
              task={t}
              priorities={week.priorities}
              onPatch={(patch) => updateTask(t.id, patch)}
              onDelete={() => {
                deleteTask(t.id)
                setEditingTaskId(null)
              }}
              onClose={() => setEditingTaskId(null)}
            />
          )
        })()}
    </div>
  )
}

// ─── Day column ────────────────────────────────────────────────────────────
function DayColumn(props: {
  day: number
  name: string
  date: number
  isToday: boolean
  isWeekend: boolean
  load: number
  maxLoad: number
  tasks: PlannerTask[]
  allDone: boolean
  priorityById: (id?: string | null) => WeeklyPriority | undefined
  dragging: string | null
  onDragStart: (id: string) => void
  onDragEnd: () => void
  onMove: (id: string, index: number) => void
  onAdd: (title: string) => void
  onToggle: (id: string, done: boolean) => void
  onToggleDay: () => void
  onOpenTask: (id: string) => void
  onDelete: (id: string) => void
  onRunTask?: (task: PlannerTask) => void
  runDisabled?: boolean
}) {
  const t = useT()
  const [overIndex, setOverIndex] = useState<number | null>(null)
  const loadPct = props.maxLoad ? (props.load / props.maxLoad) * 100 : 0
  const heavy = props.load >= 7
  const dragging = props.dragging
  const reset = () => setOverIndex(null)
  return (
    <div
      className={`day-col ${props.isToday ? 'today' : ''} ${props.isWeekend ? 'weekend' : ''} ${overIndex !== null ? 'over' : ''}`}
      onDragOver={(e) => dragging && e.preventDefault()}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) reset()
      }}
      onDrop={() => {
        if (dragging) props.onMove(dragging, overIndex ?? props.tasks.length)
        reset()
      }}
    >
      <div className="day-head">
        <label className="day-check-wrap" title={t('planner.day.markAll')}>
          <input
            type="checkbox"
            className="day-check"
            checked={props.allDone}
            onChange={props.onToggleDay}
            disabled={props.tasks.length === 0}
          />
          <span className="day-name">{props.name}</span>
        </label>
        <span className="day-date">{props.date}</span>
      </div>
      <div className="day-load" title={t('planner.day.load', { load: props.load })}>
        <div className={`day-load-fill ${heavy ? 'heavy' : ''}`} style={{ width: `${loadPct}%` }} />
      </div>
      <div
        className="day-tasks"
        onDragOver={(e) => {
          if (dragging && e.target === e.currentTarget) {
            e.preventDefault()
            setOverIndex(props.tasks.length)
          }
        }}
      >
        {props.tasks.map((t, i) => (
          <div
            key={t.id}
            className="task-slot"
            onDragOver={(e) => {
              if (!dragging) return
              e.preventDefault()
              const r = e.currentTarget.getBoundingClientRect()
              setOverIndex(e.clientY < r.top + r.height / 2 ? i : i + 1)
            }}
          >
            {dragging && overIndex === i && <div className="drop-line" />}
            <TaskCard
              task={t}
              priority={props.priorityById(t.priorityId)}
              onDragStart={() => props.onDragStart(t.id)}
              onDragEnd={() => {
                props.onDragEnd()
                reset()
              }}
              onToggle={(done) => props.onToggle(t.id, done)}
              onDelete={() => props.onDelete(t.id)}
              onOpen={() => props.onOpenTask(t.id)}
              onRun={props.onRunTask ? () => props.onRunTask!(t) : undefined}
              runDisabled={props.runDisabled}
            />
          </div>
        ))}
        {dragging && overIndex === props.tasks.length && <div className="drop-line" />}
        <AddTaskInline onAdd={props.onAdd} placeholder={t('planner.day.addTask')} />
      </div>
    </div>
  )
}

// ─── Task card (click to open the editor, drag to move/reorder) ───────────────
function TaskCard(props: {
  task: PlannerTask
  priority?: WeeklyPriority
  onDragStart: () => void
  onDragEnd: () => void
  onToggle: (done: boolean) => void
  onDelete: () => void
  onOpen: () => void
  onRun?: () => void
  runDisabled?: boolean
}) {
  const t = useT()
  const task = props.task
  return (
    <div
      className={`task-card ${task.done ? 'done' : ''}`}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move'
        props.onDragStart()
      }}
      onDragEnd={props.onDragEnd}
      role="group"
      aria-label={task.title}
      tabIndex={0}
      onClick={props.onOpen}
      onKeyDown={(e) => {
        // Only the card itself: Enter or Space on its inner buttons keep their own meaning.
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault()
          props.onOpen()
        }
      }}
      title={t('planner.card.hint')}
    >
      <div className="task-main">
        <button
          className={`task-check ${task.done ? 'on' : ''}`}
          onClick={(e) => {
            e.stopPropagation()
            props.onToggle(!task.done)
          }}
          title={task.done ? t('planner.card.markNotDone') : t('planner.card.markDone')}
          aria-label={task.done ? t('planner.card.markNotDone') : t('planner.card.markDone')}
        >
          {task.done && <CheckIcon size={11} />}
        </button>
        <span className="task-title">{task.title}</span>
        {props.onRun && (
          <button
            className="task-run"
            onClick={(e) => {
              e.stopPropagation()
              props.onRun!()
            }}
            title={props.runDisabled ? t('planner.card.runBusy') : t('planner.card.run')}
            disabled={!!props.runDisabled}
          >
            <Spark />
          </button>
        )}
        <button
          className="task-del"
          onClick={(e) => {
            e.stopPropagation()
            props.onDelete()
          }}
          title={t('planner.card.delete')}
          aria-label={t('planner.card.delete')}
        >
          <XIcon size={13} />
        </button>
      </div>
      <div className="task-meta">
        {task.timeOfDay && (
          <span className="task-time">
            {task.timeOfDay}
            {task.endTime ? `–${task.endTime}` : ''}
          </span>
        )}
        <span className="chip effort-tag">{t(EFFORT_TAG_KEYS[task.effort ?? 'medium'])}</span>
        {props.priority && <span className="chip task-prio">{props.priority.title}</span>}
      </div>
    </div>
  )
}

function AddTaskInline({ onAdd, placeholder }: { onAdd: (t: string) => void; placeholder: string }) {
  const [val, setVal] = useState('')
  return (
    <input
      className="add-task-inline"
      placeholder={placeholder}
      value={val}
      onChange={(e) => setVal(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && val.trim()) {
          onAdd(val)
          setVal('')
        }
      }}
      onBlur={() => {
        if (val.trim()) {
          onAdd(val)
          setVal('')
        }
      }}
    />
  )
}

// ─── Assist drawer ───────────────────────────────────────────────────────────
function AssistDrawer(props: {
  mode: PlannerAssistMode
  busy: boolean
  result: any
  error: string | null
  needNotes: boolean
  notes: string
  setNotes: (v: string) => void
  onRunWithNotes: () => void
  onStart: () => void
  /** Stop the run in flight. */
  onCancel: () => void
  needImage: boolean
  image: { mediaType: string; data: string; preview: string } | null
  setImage: (v: { mediaType: string; data: string; preview: string } | null) => void
  onRunImage: () => void
  onApplyDraft: (data: any) => void
  onApplyRebalance: (data: any) => void
  onSaveReview: (mode: 'review' | 'reflect', data: any) => void
  onClose: () => void
  priorityById: (id?: string | null) => WeeklyPriority | undefined
  tasksById: (id: string) => PlannerTask | undefined
  accounts: CCAccountStatus[]
  models: ModelInfo[]
  runAccountId: string
  runModel: string
  onPickAccount: (id: string) => void
  onPickModel: (id: string) => void
}) {
  const t = useT()
  const titles: Record<PlannerAssistMode, string> = {
    review: t('planner.assist.title.review'),
    draft: t('planner.assist.title.draft'),
    reflect: t('planner.assist.title.reflect'),
    rebalance: t('planner.assist.title.rebalance'),
    import: t('planner.assist.title.import')
  }
  const fileRef = useRef<HTMLInputElement>(null)

  // While waiting for an image, accept a pasted screenshot anywhere in the window.
  useEffect(() => {
    if (!props.needImage) return
    const onPaste = async (e: ClipboardEvent) => {
      const item = Array.from(e.clipboardData?.items ?? []).find((i) => i.type.startsWith('image/'))
      const file = item?.getAsFile()
      if (file) {
        const img = await fileToImage(file)
        if (img) props.setImage(img)
      }
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [props.needImage])

  const onPickFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) {
      const img = await fileToImage(file)
      if (img) props.setImage(img)
    }
  }
  const onDropFile = async (e: React.DragEvent) => {
    e.preventDefault()
    const file = e.dataTransfer.files?.[0]
    if (file) {
      const img = await fileToImage(file)
      if (img) props.setImage(img)
    }
  }

  const r = props.result
  const isDraftLike = props.mode === 'draft' || props.mode === 'import'
  return (
    <Sheet title={titles[props.mode]} width={560} onClose={props.onClose}>
        {/* Per-run account + model — custom pickers (native select popups don't render in
            this frameless/transparent window). Kept outside the scrollable body so the
            dropdown menus aren't clipped. */}
        <div className="assist-runwith">
          <div className="assist-runwith-field">
            <span className="assist-runwith-label">{t('planner.assist.account')}</span>
            <AccountPicker
              items={props.accounts.map((a) => ({
                provider: 'claude' as const,
                id: a.id,
                name: a.name,
                loggedIn: a.loggedIn,
                email: a.email,
                plan: a.plan
              }))}
              selectedProvider="claude"
              selectedId={props.runAccountId}
              onPick={(_provider, id) => props.onPickAccount(id)}
              onManage={() => {}}
              disabled={props.busy}
            />
          </div>
          <div className="assist-runwith-field">
            <span className="assist-runwith-label">{t('planner.assist.model')}</span>
            <ModelPicker variant="select" models={props.models} value={props.runModel} onChange={props.onPickModel} disabled={props.busy} />
          </div>
        </div>

        <div className="assist-body">
          {props.needNotes && !r && (
            <div className="assist-notes">
              <p className="assist-hint">
                {t('planner.assist.notesHint')}
              </p>
              <textarea
                className="text-input textarea"
                rows={5}
                placeholder={t('planner.assist.notesPlaceholder')}
                value={props.notes}
                onChange={(e) => props.setNotes(e.target.value)}
                autoFocus
              />
              <button className="btn-primary planner-wide" onClick={props.onRunWithNotes} disabled={!props.notes.trim()}>
                <Spark /> {t('planner.assist.start.draft')}
              </button>
            </div>
          )}

          {props.needImage && !r && (
            <div className="assist-notes">
              <p className="assist-hint">
                {t('planner.assist.imageHint', { paste: modLabel('V') })}
              </p>
              <div
                className={`import-zone ${props.image ? 'has-image' : ''}`}
                onClick={() => fileRef.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={onDropFile}
              >
                {props.image ? (
                  <img className="import-preview" src={props.image.preview} alt={t('planner.assist.imageAlt')} />
                ) : (
                  <div className="import-hint">
                    <ImageIcon />
                    <span>{t('planner.assist.imageDrop')}</span>
                  </div>
                )}
                <input ref={fileRef} type="file" accept="image/*" hidden onChange={onPickFile} />
              </div>
              {props.image && (
                <div className="assist-apply-row">
                  <button className="btn-primary" onClick={props.onRunImage}>
                    <Spark /> {t('planner.assist.start.import')}
                  </button>
                  <button className="btn-ghost" onClick={() => props.setImage(null)}>
                    {t('planner.assist.clear')}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Review / Reflect / Rebalance: pick account & model, then Start. */}
          {!props.needNotes && !props.needImage && !r && !props.busy && (
            <div className="assist-notes">
              <p className="assist-hint">{t(START_HINTS[props.mode])}</p>
              <button className="btn-primary planner-wide" onClick={props.onStart}>
                <Spark /> {t(START_LABELS[props.mode])}
              </button>
            </div>
          )}

          {props.busy && (
            <div className="assist-loading">
              <div className="view-spinner" />
              <span>{t('planner.assist.thinking')}</span>
              <button type="button" className="btn-ghost" onClick={props.onCancel}>
                {t('planner.assist.cancel')}
              </button>
            </div>
          )}

          {props.error && <div className="assist-error">{props.error}</div>}

          {r && !props.busy && (
            <>
              {/* Review */}
              {props.mode === 'review' && (
                <>
                  {typeof r.score === 'number' && <ScoreRing score={r.score} />}
                  {r.summary && <p className="assist-summary">{r.summary}</p>}
                  {renderList(t('planner.assist.watchOut'), r.warnings, 'warn')}
                  {Array.isArray(r.suggestions) && r.suggestions.length > 0 && (
                    <div className="assist-section">
                      <h4>{t('planner.assist.suggestions')}</h4>
                      <ul className="assist-list">
                        {r.suggestions.map((s: any, i: number) => (
                          <li key={i}>
                            <ListMark />
                            <span>
                              <strong>{s.title}</strong>
                              {s.detail && <span> — {s.detail}</span>}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <div className="assist-apply-row">
                    <button className="btn-primary" onClick={() => props.onSaveReview('review', r)}>
                      {t('planner.assist.saveReview')}
                    </button>
                  </div>
                </>
              )}

              {/* Reflect */}
              {props.mode === 'reflect' && (
                <>
                  {r.summary && <p className="assist-summary">{r.summary}</p>}
                  {renderList(t('planner.assist.wins'), r.wins, 'good')}
                  {renderList(t('planner.assist.misses'), r.misses, 'warn')}
                  {renderList(t('planner.assist.tryNextWeek'), r.adjustments)}
                  <div className="assist-apply-row">
                    <button className="btn-primary" onClick={() => props.onSaveReview('reflect', r)}>
                      {t('planner.assist.saveReflection')}
                    </button>
                  </div>
                </>
              )}

              {/* Draft / image-import preview */}
              {isDraftLike && (
                <>
                  {r.intention && (
                    <p className="assist-summary">
                      <strong>{t('planner.assist.intention')}</strong> {r.intention}
                    </p>
                  )}
                  {Array.isArray(r.priorities) && (
                    <div className="assist-section">
                      <h4>{t('planner.assist.priorities')}</h4>
                      <ul className="assist-list">
                        {r.priorities.map((p: any, i: number) => (
                          <li key={i}>
                            <ListMark />
                            <span>{p.title ?? p}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {Array.isArray(r.tasks) && (
                    <div className="assist-section">
                      <h4>{plural(t, 'planner.assist.taskCount', r.tasks.length)}</h4>
                      <ul className="assist-list compact">
                        {r.tasks.map((tk: any, i: number) => (
                          <li key={i}>
                            <span className="draft-day">{tk.day >= 0 && tk.day <= 6 ? dayShort(t, tk.day) : '—'}</span>
                            {tk.title}
                            {tk.effort && (
                              <span className="chip effort-tag inline">
                                {EFFORT_TAG_KEYS[tk.effort as Effort] ? t(EFFORT_TAG_KEYS[tk.effort as Effort]) : tk.effort}
                              </span>
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <div className="assist-apply-row">
                    <button className="btn-primary" onClick={() => props.onApplyDraft(r)}>
                      {t('planner.assist.applyDraft')}
                    </button>
                    <button className="btn-ghost" onClick={props.onClose}>
                      {t('planner.assist.discard')}
                    </button>
                  </div>
                </>
              )}

              {/* Rebalance preview */}
              {props.mode === 'rebalance' && (
                <>
                  {r.summary && <p className="assist-summary">{r.summary}</p>}
                  {Array.isArray(r.moves) && r.moves.length > 0 ? (
                    <>
                      <div className="assist-section">
                        <h4>{t('planner.assist.proposedMoves')}</h4>
                        <ul className="assist-list">
                          {r.moves.map((m: any, i: number) => {
                            const task = props.tasksById(m.id)
                            return (
                              <li key={i}>
                                <span className="draft-day">
                                  {m.day === null ? t('planner.assist.backlog') : dayShort(t, m.day) ?? '?'}
                                </span>
                                <span>
                                  {task ? task.title : t('planner.assist.unknownTask')}
                                  {m.reason && <span className="move-reason"> — {m.reason}</span>}
                                </span>
                              </li>
                            )
                          })}
                        </ul>
                      </div>
                      <div className="assist-apply-row">
                        <button className="btn-primary" onClick={() => props.onApplyRebalance(r)}>
                          {t('planner.assist.applyMoves')}
                        </button>
                        <button className="btn-ghost" onClick={props.onClose}>
                          {t('planner.assist.discard')}
                        </button>
                      </div>
                    </>
                  ) : (
                    <p className="assist-summary">{t('planner.assist.balanced')}</p>
                  )}
                </>
              )}
            </>
          )}
        </div>
    </Sheet>
  )
}

// ─── Task editor sheet (segmented and pill selectors: native select popups don't render here) ──
function TaskModal(props: {
  task: PlannerTask
  priorities: WeeklyPriority[]
  onPatch: (patch: Partial<PlannerTask>) => void
  onDelete: () => void
  onClose: () => void
}) {
  const t = useT()
  const task = props.task
  return (
    <Sheet
      title={t('planner.modal.title')}
      width={480}
      onClose={props.onClose}
      footer={
        <>
          <button className="btn-text danger" onClick={props.onDelete}>
            {t('planner.modal.delete')}
          </button>
          <span className="planner-grow" />
          <button className="btn-primary" onClick={props.onClose}>
            {t('planner.modal.done')}
          </button>
        </>
      }
    >
      <div className="planner-form">
        <div className="form-group">
          <label htmlFor="planner-task-title">{t('planner.modal.titleLabel')}</label>
          <textarea
            id="planner-task-title"
            className="text-input textarea"
            rows={2}
            value={task.title}
            placeholder={t('planner.modal.titlePlaceholder')}
            autoFocus
            onChange={(e) => props.onPatch({ title: e.target.value })}
          />
        </div>

        <div className="form-group">
          <label>{t('planner.modal.day')}</label>
          <div className="seg-control" role="radiogroup" aria-label={t('planner.modal.day')}>
            {DAY_SHORT_KEYS.map((_key, i) => (
              <button key={i} role="radio" aria-checked={task.day === i} className={task.day === i ? 'on' : ''} onClick={() => props.onPatch({ day: i })}>
                {dayShort(t, i)}
              </button>
            ))}
            <button role="radio" aria-checked={task.day === null} className={task.day === null ? 'on' : ''} onClick={() => props.onPatch({ day: null })}>
              {t('planner.assist.backlog')}
            </button>
          </div>
        </div>

        <div className="planner-form-row">
          <div className="form-group grow">
            <label htmlFor="planner-task-start">{t('planner.modal.start')}</label>
            <input
              id="planner-task-start"
              type="time"
              className="text-input"
              value={task.timeOfDay ?? ''}
              onChange={(e) => props.onPatch({ timeOfDay: e.target.value || null })}
            />
          </div>
          <div className="form-group grow">
            <label htmlFor="planner-task-end">{t('planner.modal.end')}</label>
            <input
              id="planner-task-end"
              type="time"
              className="text-input"
              value={task.endTime ?? ''}
              onChange={(e) => props.onPatch({ endTime: e.target.value || null })}
            />
          </div>
        </div>

        <div className="form-group">
          <label>{t('planner.modal.effort')}</label>
          <div className="seg-control" role="radiogroup" aria-label={t('planner.modal.effort')}>
            {EFFORTS.map((ef) => (
              <button
                key={ef}
                role="radio"
                aria-checked={(task.effort ?? 'medium') === ef}
                className={(task.effort ?? 'medium') === ef ? 'on' : ''}
                onClick={() => props.onPatch({ effort: ef })}
              >
                {t(EFFORT_OPTION_KEYS[ef])}
              </button>
            ))}
          </div>
        </div>

        <div className="form-group">
          <label>{t('planner.modal.priority')}</label>
          <div className="pill-row">
            <button className={`pill ${!task.priorityId ? 'on' : ''}`} onClick={() => props.onPatch({ priorityId: null })}>
              {t('common.none')}
            </button>
            {props.priorities.map((p) => (
              <button
                key={p.id}
                className={`pill ${task.priorityId === p.id ? 'on' : ''}`}
                onClick={() => props.onPatch({ priorityId: p.id })}
              >
                {p.title}
              </button>
            ))}
          </div>
        </div>

        <label className="task-modal-done">
          <input type="checkbox" checked={task.done} onChange={(e) => props.onPatch({ done: e.target.checked })} />
          <span>{t('planner.modal.markDone')}</span>
        </label>
      </div>
    </Sheet>
  )
}

function ReviewCard({ review, flash, onDelete }: { review: SavedReview; flash?: boolean; onDelete: () => void }) {
  const t = useT()
  const { locale } = useLanguage()
  const [open, setOpen] = useState(false)
  const when = new Date(review.createdAt).toLocaleString(locale, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
  const title = review.mode === 'review' ? t('planner.review.weekReview') : t('planner.review.reflection')
  const score = review.score
  const tone = typeof score === 'number' ? (score >= 75 ? 'good' : score >= 50 ? 'mid' : 'low') : ''
  return (
    <div className={`review-card ${flash ? 'flash' : ''}`} data-review-id={review.id}>
      <div className="review-card-head" onClick={() => setOpen((v) => !v)}>
        {typeof score === 'number' && <span className={`review-score ${tone}`}>{score}</span>}
        <div className="review-card-meta">
          <span className="review-card-title">{title}</span>
          <span className="review-card-when">
            {when}
            {review.model ? ` · ${review.model}` : ''}
          </span>
        </div>
        <button
          className="task-del"
          onClick={(e) => {
            e.stopPropagation()
            onDelete()
          }}
          title={t('planner.review.delete')}
          aria-label={t('planner.review.delete')}
        >
          <XIcon size={13} />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-expanded={open}
          aria-label={title}
          onClick={(e) => {
            e.stopPropagation()
            setOpen((v) => !v)
          }}
        >
          <svg
            className={`review-card-chev ${open ? 'open' : ''}`}
            width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M9 18l6-6-6-6" />
          </svg>
        </button>
      </div>
      {review.summary && <p className="review-card-summary">{review.summary}</p>}
      {open && (
        <div className="review-card-body">
          {renderList(t('planner.assist.watchOut'), review.warnings, 'warn')}
          {review.suggestions && review.suggestions.length > 0 && (
            <div className="assist-section">
              <h4>{t('planner.assist.suggestions')}</h4>
              <ul className="assist-list">
                {review.suggestions.map((s, i) => (
                  <li key={i}>
                    <ListMark />
                    <span>
                      <strong>{s.title}</strong>
                      {s.detail && <span> — {s.detail}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {renderList(t('planner.assist.wins'), review.wins, 'good')}
          {renderList(t('planner.assist.misses'), review.misses, 'warn')}
          {renderList(t('planner.assist.tryNextWeek'), review.adjustments)}
        </div>
      )}
    </div>
  )
}

function renderList(title: string, items: unknown, tone?: 'good' | 'warn') {
  if (!Array.isArray(items) || items.length === 0) return null
  return (
    <div className="assist-section">
      <h4>{title}</h4>
      <ul className="assist-list">
        {items.map((it, i) => (
          <li key={i}>
            <ListMark tone={tone} />
            <span>{String(it)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** The mark before a list row: a check for wins, an alert for warnings, else a dot. */
function ListMark({ tone }: { tone?: 'good' | 'warn' }) {
  return (
    <span className={`assist-mark ${tone ?? ''}`} aria-hidden="true">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        {tone === 'good' ? (
          <path d="M20 6L9 17l-5-5" />
        ) : tone === 'warn' ? (
          <>
            <circle cx="12" cy="12" r="9" />
            <path d="M12 8v4M12 16h.01" />
          </>
        ) : (
          <circle cx="12" cy="12" r="2.5" fill="currentColor" />
        )}
      </svg>
    </span>
  )
}

function ScoreRing({ score }: { score: number }) {
  const pct = Math.max(0, Math.min(100, score))
  const tone = pct >= 75 ? 'good' : pct >= 50 ? 'mid' : 'low'
  return (
    <div className={`score-ring ${tone}`}>
      <svg viewBox="0 0 36 36" width="64" height="64">
        <circle className="ring-bg" cx="18" cy="18" r="15.9" />
        <circle
          className="ring-fg"
          cx="18"
          cy="18"
          r="15.9"
          strokeDasharray={`${pct}, 100`}
          transform="rotate(-90 18 18)"
        />
      </svg>
      <div className="score-num">
        {pct}
        <span>/100</span>
      </div>
    </div>
  )
}

function MiniRing({ pct }: { pct: number }) {
  const p = Math.max(0, Math.min(100, pct))
  return (
    <div className="mini-ring">
      <svg viewBox="0 0 36 36" width="40" height="40">
        <circle className="ring-bg" cx="18" cy="18" r="15.9" />
        <circle
          className="ring-fg good"
          cx="18"
          cy="18"
          r="15.9"
          strokeDasharray={`${p}, 100`}
          transform="rotate(-90 18 18)"
        />
      </svg>
      <span className="mini-ring-num">{p}%</span>
    </div>
  )
}

function fileToImage(
  file: File
): Promise<{ mediaType: string; data: string; preview: string } | null> {
  return new Promise((resolve) => {
    if (!file.type.startsWith('image/')) return resolve(null)
    const reader = new FileReader()
    reader.onload = () => {
      const url = String(reader.result)
      const comma = url.indexOf(',')
      resolve(comma >= 0 ? { mediaType: file.type, data: url.slice(comma + 1), preview: url } : null)
    }
    reader.onerror = () => resolve(null)
    reader.readAsDataURL(file)
  })
}

function ImageIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <circle cx="8.5" cy="8.5" r="1.5" />
      <path d="M21 15l-5-5L5 21" />
    </svg>
  )
}

function Spark() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" />
    </svg>
  )
}

function Icon({ size, children }: { size: number; children: React.ReactNode }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  )
}
function XIcon({ size = 14 }: { size?: number }) {
  return <Icon size={size}><path d="M6 6l12 12M18 6L6 18" /></Icon>
}
function CheckIcon({ size = 14 }: { size?: number }) {
  return <Icon size={size}><path d="M20 6L9 17l-5-5" /></Icon>
}
function ChevronIcon({ dir }: { dir: 'left' | 'right' }) {
  return <Icon size={16}><path d={dir === 'left' ? 'M15 18l-6-6 6-6' : 'M9 18l6-6-6-6'} /></Icon>
}
