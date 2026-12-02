import { useEffect, useMemo, useRef } from 'react'
import type { OrbState } from '../lib/assistant-orb-pure'

// The assistant orb (labs): a sphere of points with radial spikes and a small core at its
// centre that leans toward the pointer. Drawn on a 2D canvas from a plain loop that reads
// the state from a ref, so a state change never re-renders per frame, and the loop stops
// with the component (views unmount when left) and while the window is hidden.
//
// No voice yet: "listen" stands for "waiting on you" and pulses on its own, and "speak"
// simulates its level. The colours are the theme's tokens, re-read now and then so a theme
// change follows.
//
// Under reduced motion there is no loop: one still frame is drawn, and drawn again when the
// state or the size changes (a resize clears the canvas).

interface Props {
  state: OrbState
  /** A ceiling on redraws per second, for an orb that is always up (the mini orb). */
  maxFps?: number
  /** The sphere's size as a share of the box's smaller side (0.42 leaves room for the
   *  speaking burst; a small orb in a disc can afford more). */
  fill?: number
  /** How many points the sphere has. A small orb takes fewer, so they stay apart. */
  points?: number
}

interface Tuning {
  speed: number
  /** Which token the points take. */
  tone: 'dust' | 'accent' | 'warn'
}

const TUNING: Record<OrbState, Tuning> = {
  idle: { speed: 0.2, tone: 'dust' },
  listen: { speed: 0.3, tone: 'warn' },
  think: { speed: 0.3, tone: 'dust' },
  speak: { speed: 0.5, tone: 'accent' }
}

const N = 460
const TAU = Math.PI * 2

interface Point {
  x: number
  y: number
  z: number
  ph: number
}

// Fibonacci sphere: evenly spread points, each with its own phase.
const makePoints = (n: number): Point[] => Array.from({ length: n }, (_, i) => {
  const y = 1 - (2 * (i + 0.5)) / n
  const r = Math.sqrt(1 - y * y)
  const g = i * 2.399963
  return { x: Math.cos(g) * r, y, z: Math.sin(g) * r, ph: ((i * 0.618034) % 1) * TAU }
})

/** The sphere's radius the drawing was tuned at: dots and lines shrink below it. */
const R_TUNED = 104

export default function AssistantOrb({ state, maxFps, fill = 0.42, points = N }: Props) {
  const POINTS = useMemo(() => makePoints(Math.max(40, Math.round(points))), [points])
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const stateRef = useRef<OrbState>(state)
  stateRef.current = state
  const redrawRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    const wrap = wrapRef.current
    const cv = canvasRef.current
    const ctx = cv?.getContext('2d')
    if (!wrap || !cv || !ctx) return

    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
    const calm = reduced ? 0.35 : 1
    const colors = { dust: '#888', accent: '#888', warn: '#888' }
    const readColors = (): void => {
      const cs = getComputedStyle(wrap)
      colors.dust = cs.getPropertyValue('--text-2').trim() || colors.dust
      colors.accent = cs.getPropertyValue('--accent').trim() || colors.accent
      colors.warn = cs.getPropertyValue('--warn').trim() || colors.warn
    }

    let W = 0
    let H = 0
    const size = (): void => {
      const d = window.devicePixelRatio || 1
      W = wrap.clientWidth
      H = wrap.clientHeight
      cv.width = Math.max(1, Math.round(W * d))
      cv.height = Math.max(1, Math.round(H * d))
      ctx.setTransform(d, 0, 0, d, 0, 0)
    }
    const ro = new ResizeObserver(() => {
      size()
      if (reduced) frame(0)
    })
    ro.observe(wrap)
    size()
    readColors()

    const mouse: { x: number | null; y: number | null } = { x: null, y: null }
    const onMove = (ev: MouseEvent): void => {
      mouse.x = ev.clientX
      mouse.y = ev.clientY
    }
    const onLeave = (): void => {
      mouse.x = null
      mouse.y = null
    }
    if (!reduced) {
      wrap.addEventListener('mousemove', onMove)
      wrap.addEventListener('mouseleave', onLeave)
    }

    const core = { x: 0, y: 0, r: 1 }
    let ang = 0
    let last = 0
    let amp = 0
    let tick = 0
    let raf = 0
    let drawn = 0
    const gap = maxFps && maxFps > 0 ? 1000 / maxFps : 0

    const frame = (ts: number): void => {
      if (!reduced) raf = requestAnimationFrame(frame)
      if (document.hidden && !reduced) return
      if (gap && !reduced && ts - drawn < gap) return
      drawn = ts
      const t = ts / 1000
      const dt = Math.min(0.05, last ? t - last : 0)
      last = t
      const s = stateRef.current
      const c = TUNING[s]
      ang += c.speed * calm * dt
      if (reduced || ++tick % 60 === 0) readColors()

      // Waiting pulses slowly; speaking simulates a voice level until there is one.
      const target =
        s === 'speak' ? Math.abs(Math.sin(t * 7) * Math.sin(t * 3.1)) : s === 'listen' ? 0.35 + 0.25 * Math.sin(t * 2.4) : 0
      amp = reduced ? target : amp + (target - amp) * 0.2

      ctx.clearRect(0, 0, W, H)
      // From the smaller side, with a floor so the orb never collapses in a short window.
      const R = Math.max(24, Math.min(W, H) * fill)
      // A small orb is the same drawing, smaller: its dots and lines shrink with it.
      const sz = Math.max(0.55, Math.min(1, R / R_TUNED))
      const cx = W / 2
      const cy = H / 2
      const ca = Math.cos(ang)
      const sa = Math.sin(ang)
      const ct = Math.cos(0.35)
      const sn = Math.sin(0.35)
      const proj = (x: number, y: number, z: number): [number, number, number] => {
        const X = x * ca + z * sa
        const Z0 = -x * sa + z * ca
        const Y = y * ct - Z0 * sn
        const Z = y * sn + Z0 * ct
        const k = 1.9 / (1.9 - Z * 0.5)
        return [cx + X * R * 0.75 * k, cy + Y * R * 0.75 * k, Z]
      }

      const thinking = s === 'think'
      const base = colors[c.tone]
      const hot = colors.accent

      // The core sits at the sphere's centre. It does not wander on its own (off-centre it
      // reads as a drawing mistake); it only leans a little toward the pointer while the
      // pointer is over the orb, and eases back when it leaves.
      let tx = 0
      let ty = 0
      if (mouse.x !== null && mouse.y !== null) {
        const rect = cv.getBoundingClientRect()
        const mx = mouse.x - (rect.left + cx)
        const my = mouse.y - (rect.top + cy)
        const md = Math.sqrt(mx * mx + my * my) || 1
        const lean = Math.min(1, md / 400) * R * 0.05 * calm
        tx = (mx / md) * lean
        ty = (my / md) * lean
      }
      const ce = Math.min(1, dt * 3)
      core.x += (tx - core.x) * ce
      core.y += (ty - core.y) * ce
      const tr =
        s === 'idle'
          ? 1 + 0.12 * Math.sin(t * 1.5)
          : s === 'listen'
            ? 1.1 + 0.9 * amp
            : s === 'speak'
              ? 1.2 + 1.3 * amp
              : 1 + 0.35 * Math.sin(t * 2.2)
      core.r += (tr - core.r) * Math.min(1, dt * 10)
      const cr = R * 0.035 * core.r
      const ccol = thinking ? hot : base
      ctx.fillStyle = ccol
      ctx.strokeStyle = ccol
      ctx.globalAlpha = 0.9
      ctx.beginPath()
      ctx.arc(cx + core.x, cy + core.y, cr, 0, TAU)
      ctx.fill()
      // A soft halo round the core rather than a ring: discs stacked on its centre, each
      // faint, so it fades outward and breathes with the core instead of sitting beside it.
      const halo = cr * (2.6 + 0.5 * Math.sin(t * 1.5))
      ctx.globalAlpha = 0.045
      for (let k = 1; k <= 7; k++) {
        ctx.beginPath()
        ctx.arc(cx + core.x, cy + core.y, cr + ((halo - cr) * k) / 7, 0, TAU)
        ctx.fill()
      }

      ctx.lineWidth = 0.8 * sz
      for (const p of POINTS) {
        let d = 0
        let L = 0.03
        let glow = 0
        if (s === 'idle') {
          d = 0.02 * Math.sin(t * 1.5)
          L = 0.03 + 0.025 * (0.5 + 0.5 * Math.sin(t * 1.5 + p.ph))
        } else if (s === 'listen') {
          d = 0.04 * amp
          L = 0.03 + 0.36 * amp * Math.abs(Math.sin(t * 5 + p.ph) * Math.sin(t * 2.3 + p.ph * 1.7))
        } else if (s === 'speak') {
          d = 0.06 * amp
          L = 0.03 + 0.05 * amp + 0.48 * amp * Math.abs(Math.sin(p.x * 4 + t * 9) * Math.cos(p.y * 5 - t * 6))
        } else {
          const w = 0.5 + 0.5 * Math.sin(t * 2.2 - p.y * 2.5 + p.ph * 0.3)
          d = 0.11
          L = -(0.08 + 0.3 * w)
          glow = w * 0.7
        }
        const B = 0.72 * (1 + d)
        const T = B + L
        const q0 = proj(p.x * B, p.y * B, p.z * B)
        const q1 = proj(p.x * T, p.y * T, p.z * T)
        const depth = (q0[2] + 0.9) / 1.8
        const al = 0.2 + 0.8 * depth
        const rad = (0.9 + (0.7 * (q1[2] + 1)) / 2) * sz
        const tip = thinking ? q0 : q1

        ctx.strokeStyle = base
        ctx.fillStyle = base
        ctx.globalAlpha = al * 0.5
        ctx.beginPath()
        ctx.moveTo(q0[0], q0[1])
        ctx.lineTo(q1[0], q1[1])
        ctx.stroke()
        ctx.globalAlpha = al * 0.6
        ctx.beginPath()
        ctx.arc(q0[0], q0[1], 0.7 * sz, 0, TAU)
        ctx.fill()
        ctx.globalAlpha = al
        ctx.beginPath()
        ctx.arc(tip[0], tip[1], rad, 0, TAU)
        ctx.fill()

        if (glow > 0.04) {
          const ga = Math.min(1, glow) * (0.4 + 0.6 * depth)
          ctx.strokeStyle = hot
          ctx.fillStyle = hot
          ctx.globalAlpha = ga * 0.8
          ctx.beginPath()
          ctx.moveTo(q0[0], q0[1])
          ctx.lineTo(q1[0], q1[1])
          ctx.stroke()
          ctx.globalAlpha = ga
          ctx.beginPath()
          ctx.arc(q1[0], q1[1], (0.9 + 0.8 * glow) * sz, 0, TAU)
          ctx.fill()
        }
      }
      ctx.globalAlpha = 1
    }
    if (reduced) {
      frame(0)
      redrawRef.current = () => frame(0)
    } else raf = requestAnimationFrame(frame)

    return () => {
      redrawRef.current = null
      cancelAnimationFrame(raf)
      ro.disconnect()
      wrap.removeEventListener('mousemove', onMove)
      wrap.removeEventListener('mouseleave', onLeave)
    }
  }, [POINTS, fill, maxFps])

  // A still orb does not loop, so a new state is drawn here.
  useEffect(() => redrawRef.current?.(), [state])

  return (
    <div ref={wrapRef} className="assistant-orb" aria-hidden="true">
      <canvas ref={canvasRef} aria-hidden="true" />
    </div>
  )
}
