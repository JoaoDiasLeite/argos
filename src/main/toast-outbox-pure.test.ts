import { describe, it, expect } from 'vitest'
import { NO_TOAST, toastCreated, toastLoaded, toastSend, type ToastMessage } from './toast-outbox-pure'

const approval = (id: string): ToastMessage => ({ channel: 'toast:approval', args: [{ approvalId: id }] })
const resolved = (id: string): ToastMessage => ({ channel: 'approval:resolved', args: [id] })

describe('toast outbox', () => {
  it('opens the window for something to show and holds it until the page has loaded', () => {
    const first = toastSend(NO_TOAST, approval('a'), true)
    expect(first.create).toBe(true)
    expect(first.deliver).toEqual([])
    const loaded = toastLoaded(first.box)
    expect(loaded.deliver).toEqual([approval('a')])
    expect(loaded.box.phase).toBe('ready')
  })

  it('does not open a window only to withdraw something from it', () => {
    const r = toastSend(NO_TOAST, resolved('a'), false)
    expect(r.create).toBe(false)
    expect(r.deliver).toEqual([])
    expect(r.box).toEqual(NO_TOAST)
  })

  it('a second request while the page loads joins the queue: no second window, same order', () => {
    const first = toastSend(NO_TOAST, approval('a'), true)
    const second = toastSend(first.box, approval('b'), true)
    const third = toastSend(second.box, resolved('a'), false)
    expect(second.create).toBe(false)
    expect(third.create).toBe(false)
    expect(second.deliver).toEqual([])
    expect(third.deliver).toEqual([])
    expect(toastLoaded(third.box).deliver).toEqual([approval('a'), approval('b'), resolved('a')])
  })

  it('holds what is sent to a window created ahead, before its page has loaded', () => {
    const r = toastSend(toastCreated(), approval('a'), true)
    expect(r.create).toBe(false)
    expect(toastLoaded(r.box).deliver).toEqual([approval('a')])
  })

  it('sends straight through once loaded, and a reload replays nothing', () => {
    const ready = toastLoaded(toastCreated()).box
    const r = toastSend(ready, resolved('a'), false)
    expect(r.deliver).toEqual([resolved('a')])
    expect(r.create).toBe(false)
    expect(toastLoaded(r.box).deliver).toEqual([])
  })

  it('a load event with no window does nothing', () => {
    expect(toastLoaded(NO_TOAST)).toEqual({ box: NO_TOAST, deliver: [] })
  })
})
