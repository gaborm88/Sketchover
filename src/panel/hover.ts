// Notices when resting the pointer on an element shows something new, like a menu or a tooltip.
// A page that changes by itself must not give hover steps, so each one is decided afterwards: what the
// hover showed must go away when the pointer leaves it, or the user must act on it while it shows.
import { BAR_TAG } from '../capture/bar-tag.ts'
import { targetOf } from './describe.ts'

const REST_MS = 500
/** What the hover showed must start changing within this time of the pointer entering. */
const REVEAL_MS = 1000
/** And be gone within this time of the pointer leaving the element and what it showed. */
const LEAVE_MS = 1000
const MOVE_PX = 4
const MIN_PX = 8

type Entry = { el: Element; at: number; baseline: Set<Element>; seenAt: number; x: number; y: number; restFrom: number; done: boolean }
type Pending = { el: Element; revealed: Element[]; decide: (keep: boolean) => void; leftAt: number | null }

const shows = (el: Element) => {
  const { width, height } = el.getBoundingClientRect()
  return el.isConnected && width >= MIN_PX && height >= MIN_PX && el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
}
const scan = () => new Set([...document.querySelectorAll('body *')].filter((el) => el.localName !== BAR_TAG && shows(el)))

function within(container: Element, node: Node | null) {
  for (; node; node = node.parentNode ?? (node as ShadowRoot).host ?? null) if (node === container) return true
  return false
}

/** `found` is called with the hovered element while what it showed is on screen, and returns how to decide that step. */
export function watchHovers(recording: () => boolean, onBar: (event: Event) => boolean, found: (el: Element) => (keep: boolean) => void) {
  const mutated = new WeakMap<Node, number>()
  let dirty = true
  new MutationObserver((records) => {
    const now = performance.now()
    for (const record of records) {
      if (record.type === 'attributes') mutated.set(record.target, now)
      for (const node of record.addedNodes) mutated.set(node, now)
    }
    dirty = true
  }).observe(document, { subtree: true, childList: true, attributes: true })

  let lastSeen = new Set<Element>()
  let seenAt = 0
  let entry: Entry | null = null
  let pointer: Node | null = null
  const pending: Pending[] = []

  // A change that began before the pointer entered, or too long after, was not caused by it. A CSS reveal changes no DOM.
  const causedBy = (el: Element, { at, seenAt }: Entry) => {
    for (let node: Node | null = el; node; node = node.parentNode) {
      const changed = mutated.get(node)
      if (changed === undefined || changed < seenAt) continue
      return changed >= at && changed - at <= REVEAL_MS
    }
    return true
  }
  // A submenu keeps the menu it opened from pending.
  const inside = (from: number) => pending.slice(from).some((p) => [p.el, ...p.revealed].some((el) => within(el, pointer)))
  const decide = (p: Pending, keep: boolean) => {
    pending.splice(pending.indexOf(p), 1)
    p.decide(keep)
  }

  setInterval(() => {
    const now = performance.now()
    for (const [i, p] of [...pending.entries()].reverse()) {
      const showing = p.revealed.some(shows)
      if (inside(i)) {
        p.leftAt = null
        if (!showing) decide(p, false)
      } else {
        p.leftAt ??= now
        if (!showing) decide(p, true)
        else if (now - p.leftAt > LEAVE_MS) decide(p, false)
      }
    }
    const open = entry && !entry.done
    if (!dirty && !open) return
    dirty = false
    const seen = scan()
    if (entry && open && now - entry.restFrom >= REST_MS) {
      const revealed = [...seen].filter((el) => !entry!.baseline.has(el) && causedBy(el, entry!))
      if (revealed.length) {
        entry.done = true
        const outermost = revealed.filter((el) => !revealed.some((other) => other !== el && other.contains(el)))
        pending.push({ el: entry.el, revealed: outermost, decide: found(entry.el), leftAt: null })
      }
    }
    lastSeen = seen
    seenAt = now
    if (entry && now - entry.at > REVEAL_MS + REST_MS) entry.done = true
  }, 100)

  addEventListener('pointermove', (event) => {
    if (!event.isTrusted) return
    dirty = true
    const node = event.composedPath()[0]
    pointer = node instanceof Element && !onBar(event) ? node : null
    if (!pointer || !recording()) return void (entry = null)
    const el = targetOf(pointer as Element)
    // The page's background is not something the user rests on to see more.
    if (el === document.body || el === document.documentElement) return void (entry = null)
    const { clientX: x, clientY: y } = event
    const now = performance.now()
    if (el !== entry?.el) entry = { el, at: now, baseline: lastSeen, seenAt, x, y, restFrom: now, done: false }
    else if (Math.hypot(x - entry.x, y - entry.y) > MOVE_PX) Object.assign(entry, { x, y, restFrom: now })
  }, { capture: true, passive: true })
  addEventListener('pointerout', (event) => {
    if (event.isTrusted && !event.relatedTarget) pointer = entry = null
  }, true)

  /** A click or key press: what a hover showed and the user acts on was a hover; what opens on a click was not. */
  const act = (event: Event) => {
    if (!event.isTrusted || onBar(event)) return
    if (entry) entry.done = true
    for (const [i, p] of [...pending.entries()].reverse()) if (inside(i) && p.revealed.some(shows)) decide(p, true)
  }
  addEventListener('pointerdown', act, true)
  addEventListener('keydown', act, true)
}
