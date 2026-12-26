// Runs in every page before the app's own scripts.
import { fieldValue, getVersion, hasLostStyles, isTextField, keepTyped, maskedAreas, read, rememberTyped, settle, typed } from '../capture/page.ts'
import type { BarState, ElementInfo, Interaction, Message } from '../capture/types.ts'
import { Bar } from './bar.ts'
import { describe, targetOf } from './describe.ts'
import { watchHovers } from './hover.ts'

declare global {
  interface Window {
    dmSend(message: Message): Promise<BarState>
    dmPage: {
      settle: typeof settle
      read: typeof read
      getVersion: typeof getVersion
      beginScreenshot(mask: boolean, values: string[]): void
      endScreenshot(): void
      render(state: BarState): void
      hide(): void
    }
  }
}

const RELOAD = 'Reload the page before you record: some of its styles can only be read while it loads'

function start() {
  const bar = new Bar()
  let mode: BarState['mode'] = 'idle'
  let shown = false
  const attach = () => {
    if (shown && document.readyState !== 'loading') bar.attach()
  }
  let lostStyles = document.readyState !== 'loading' && hasLostStyles()
  const render = (state: BarState) => {
    mode = state.mode
    // A page that comes in front while recording is a step, also when no click led to it.
    if (!shown && mode === 'recording' && document.visibilityState === 'visible') record('page', null)
    shown = true
    if (mode !== 'idle') lostStyles = false
    bar.render(lostStyles && !state.failed ? { ...state, status: RELOAD } : state)
    attach()
  }
  const hide = () => {
    shown = false
    bar.remove()
  }
  Object.defineProperty(window, 'dmPage', {
    value: {
      settle,
      read,
      getVersion,
      render,
      hide,
      beginScreenshot: (mask: boolean, values: string[]) => bar.beginScreenshot(mask ? maskedAreas(values) : []),
      endScreenshot: () => bar.endScreenshot(),
    },
  })

  bar.render({ mode: 'idle', status: '', failed: false })
  void window.dmSend({ type: 'hello' }).then(render)
  // The extension can also start on a page that has loaded already.
  addEventListener('DOMContentLoaded', attach)
  new MutationObserver(attach).observe(document, { subtree: true, childList: true, attributeFilter: ['open'] })

  function act(action: ReturnType<Bar['actionOf']>) {
    if (!action) return
    // Stop at once, so that moving focus to the name field does not count as an interaction.
    if (action === 'stop') mode = 'naming'
    void window.dmSend(action === 'save' || action === 'plan' ? { type: 'save', name: bar.flowName, plan: action === 'plan' } : { type: action })
  }

  const record = (kind: Interaction['kind'], element: ElementInfo | null) => {
    if (mode === 'recording') void window.dmSend({ type: 'interaction', interaction: { kind, element }, typed })
  }

  // Before the shortcut, so that snapping while a hover shows keeps that hover.
  watchHovers(() => mode === 'recording', (event) => bar.owns(event), (el) => {
    const hover = crypto.randomUUID()
    void window.dmSend({ type: 'interaction', interaction: { kind: 'hover', element: describe(el) }, typed, hover })
    return (keep) => void window.dmSend({ type: 'hover', hover, keep })
  })

  let pointer: Element | null = null
  addEventListener('pointermove', (event) => {
    const node = event.composedPath()[0]
    if (event.isTrusted) pointer = node instanceof Element && !bar.owns(event) ? node : null
  }, { capture: true, passive: true })

  // Alt+Shift+S (Option+Shift+S on macOS) snaps the element under the pointer, wherever the focus is. The app never sees the S.
  let snapKey = false
  for (const type of ['keydown', 'keypress', 'keyup']) {
    addEventListener(type, (event) => {
      const { code, altKey, shiftKey, ctrlKey, metaKey, repeat } = event as KeyboardEvent
      const isSnap = mode === 'recording' && code === 'KeyS' && altKey && shiftKey && !ctrlKey && !metaKey
      if (!event.isTrusted || code !== 'KeyS' || !(isSnap || snapKey)) return
      event.stopImmediatePropagation()
      event.preventDefault()
      snapKey = type !== 'keyup'
      if (type === 'keydown' && isSnap && !repeat) record('snap', pointer?.isConnected ? describe(targetOf(pointer)) : null)
    }, true)
  }

  let pressed: { node: Element; target: Element; info: ElementInfo } | null = null
  let toggledByLabel: Element | null = null
  let uncommitted: HTMLElement | null = null

  const commit = () => {
    if (!uncommitted) return
    const field = uncommitted
    uncommitted = null
    keepTyped(field)
    record('input', describe(field))
  }

  const handlers: Record<string, (event: Event, node: Element) => void> = {
    pointerdown(_event, node) {
      const target = targetOf(node)
      pressed = { node, target, info: describe(target) }
    },
    pointerup() {
      // An app may remove the element while the button is down; then no click follows.
      const press = pressed
      setTimeout(() => {
        if (press && pressed === press && !press.node.isConnected) record('click', press.info)
        if (pressed === press) pressed = null
      })
    },
    click(_event, node) {
      if (node === toggledByLabel) {
        toggledByLabel = null
        return
      }
      const target = targetOf(node)
      const press = pressed
      pressed = null
      const label = node.closest('label')
      if (label?.control === target && target !== node) {
        toggledByLabel = target
        setTimeout(() => (toggledByLabel = null))
      }
      // Opening a native select shows nothing on the page; choosing a value does.
      if (target instanceof HTMLSelectElement) return
      record('click', press?.target === target ? press.info : describe(target))
    },
    beforeinput(_event, node) {
      const field = fieldOf(node)
      // The app may have taken the previous value and cleared the field, like a to-do list does.
      if (isTextField(field) && !fieldValue(field)) keepTyped(field)
    },
    input(_event, node) {
      const field = fieldOf(node)
      if (!isTextField(field)) return
      uncommitted = field
      rememberTyped(field)
      if (mode === 'recording') void window.dmSend({ type: 'typed', typed })
    },
    change(_event, node) {
      if (node instanceof HTMLSelectElement) record('change', describe(node))
      else if (node === uncommitted) commit()
    },
    // Fields that rewrite their own value, and editable text, do not fire "change".
    focusout: commit,
  }
  for (const [type, handle] of Object.entries(handlers)) {
    addEventListener(
      type,
      (event) => {
        const node = event.composedPath()[0]
        if (event.isTrusted && node instanceof Element && !bar.owns(event)) handle(event, node)
      },
      true,
    )
  }

  // The app never sees events on the bar, and pressing it does not take focus from an open menu.
  const hidden = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu', 'touchstart', 'touchend',
    'keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'change', 'focusin', 'focus', 'focusout', 'blur', 'wheel']
  for (const type of hidden) {
    addEventListener(
      type,
      (event) => {
        if (!bar.owns(event)) return
        event.stopImmediatePropagation()
        if (type === 'mousedown' && !bar.isNameField(event)) event.preventDefault()
        if (!event.isTrusted) return
        if (type === 'click') act(bar.actionOf(event))
        if (type === 'keydown' && (event as KeyboardEvent).key === 'Enter' && bar.isNameField(event)) act('save')
      },
      { capture: true, passive: false },
    )
  }
}

/** The whole editable area, when the event is on a part of it. */
function fieldOf(node: Element) {
  while (node.parentElement?.isContentEditable) node = node.parentElement
  return node
}

// The plan opened from the bar shares the browser, but not the bar.
if (window === window.top && location.hash !== '#sketchover-plan') start()
