import { BAR_TAG } from '../capture/bar-tag.ts'
import type { BarState, Rect } from '../capture/types.ts'

const WARNING =
  "Captured pages, including any customer data on them, can be sent to your agent's model."

const CSS_TEXT = `
  .bar { position: fixed; left: 50%; bottom: 16px; transform: translateX(-50%); display: flex; gap: 8px;
    align-items: center; max-width: min(720px, 94vw); box-sizing: border-box; padding: 8px 12px; border-radius: 12px;
    background: #17181c; color: #f4f4f5; font: 13px/1.4 system-ui, sans-serif; pointer-events: auto;
    box-shadow: 0 4px 20px rgb(0 0 0 / .35), 0 0 0 1px rgb(255 255 255 / .12); }
  .bar.small { left: auto; right: 16px; transform: none; }
  button { flex: none; font: 600 13px/1 system-ui, sans-serif; color: inherit; background: #33353d; border: 0;
    border-radius: 7px; padding: 8px 12px; cursor: pointer; }
  button:hover { background: #454853; }
  button:focus-visible, input:focus-visible { outline: 2px solid #8ab4ff; outline-offset: 1px; }
  button:disabled { opacity: .45; cursor: default; }
  button.primary { background: #c62f3b; }
  button.primary:hover { background: #d8404c; }
  input { font: 13px/1 system-ui, sans-serif; width: 200px; padding: 7px 9px; border: 1px solid #666a78;
    border-radius: 7px; background: #fff; color: #17181c; }
  [role=status] { min-width: 0; overflow-wrap: anywhere; }
  .failed { color: #ff9c9c; }
  .mask { position: fixed; background: #8a8d96; }
`
const SNAP_KEYS = navigator.platform.startsWith('Mac') ? 'Option+Shift+S' : 'Alt+Shift+S'
type Action = 'record' | 'accept' | 'cancel' | 'snap' | 'undo' | 'stop' | 'resize' | 'save' | 'plan'

export class Bar {
  private host = document.createElement(BAR_TAG)
  private root = this.host.attachShadow({ mode: 'open' })
  private panel = document.createElement('div')
  private status = document.createElement('span')
  private controls = document.createElement('span')
  private name = document.createElement('input')
  private mode: BarState['mode'] | null = null
  private small = false

  constructor() {
    // Built through the DOM and CSSOM, because strict pages forbid innerHTML and <style>.
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(CSS_TEXT)
    this.root.adoptedStyleSheets = [sheet]
    const hostStyle = { all: 'initial', display: 'block', position: 'fixed', inset: '0', width: '100vw', height: '100vh', 'pointer-events': 'none', background: 'none', border: '0', overflow: 'visible', 'z-index': '2147483647' }
    for (const [property, value] of Object.entries(hostStyle)) this.host.style.setProperty(property, value, 'important')
    this.host.popover = 'manual'
    this.panel.className = 'bar'
    this.controls.style.display = 'contents'
    this.status.role = 'status'
    this.name.placeholder = 'Flow name'
    this.name.setAttribute('aria-label', 'Flow name')
    this.panel.append(this.controls, this.status)
    this.root.append(this.panel)
  }

  /** Keeps the bar on the page and on top. A modal dialog makes everything outside it unclickable. */
  attach() {
    const parent = [...document.querySelectorAll('dialog:modal')].at(-1) ?? document.documentElement
    if (this.host.parentNode === parent) return
    parent.append(this.host)
    this.host.showPopover()
  }

  remove() {
    this.host.remove()
  }

  owns(event: Event) {
    return event.composedPath().includes(this.host)
  }

  /** The button an event is on, or the name field. */
  actionOf(event: Event): Action | null {
    const button = (event.composedPath()[0] as Element).closest?.('button')
    return button && !button.disabled ? (button.dataset.action as Action) : null
  }
  isNameField(event: Event) {
    return event.composedPath()[0] === this.name
  }
  get flowName() {
    return this.name.value
  }

  render({ mode, status, failed, small = false }: BarState) {
    small &&= mode === 'recording'
    this.status.textContent = mode === 'consent' ? WARNING : status
    this.status.className = failed ? 'failed' : ''
    // What went wrong shows in the small bar too.
    this.status.style.display = small && !failed ? 'none' : ''
    if (mode === this.mode && small === this.small) return
    this.mode = mode
    this.small = small
    this.panel.classList.toggle('small', small)
    const button = (action: Action, label: string, primary = false, disabled = false) => {
      const el = document.createElement('button')
      el.type = 'button'
      el.dataset.action = action
      el.textContent = label
      el.disabled = disabled
      if (primary) el.className = 'primary'
      return el
    }
    if (mode === 'consent') this.controls.replaceChildren(button('accept', 'Accept and record', true), button('cancel', 'Cancel'))
    else if (small) this.controls.replaceChildren(button('stop', 'Stop', true), Object.assign(button('resize', 'Show'), { title: 'Show the whole bar' }))
    else if (mode === 'naming' || mode === 'saving') {
      this.controls.replaceChildren(this.name, button('save', 'Save flow', true, mode === 'saving'), button('plan', 'Save and plan', false, mode === 'saving'))
      if (mode === 'naming') this.name.focus()
    } else {
      const recording = mode === 'recording'
      this.name.value = ''
      this.controls.replaceChildren(
        button('record', 'Record', !recording, recording),
        Object.assign(button('snap', `Snap (${SNAP_KEYS})`, false, !recording), { title: `Snap the element under the pointer: ${SNAP_KEYS}` }),
        Object.assign(button('undo', 'Undo step', false, !recording), { title: 'Remove the last recorded step' }),
        button('stop', 'Stop', recording, !recording),
        ...(recording ? [Object.assign(button('resize', 'Hide'), { title: 'Keep only Stop in the corner' })] : []),
      )
    }
  }

  beginScreenshot(areas: Rect[]) {
    this.panel.style.display = 'none'
    const masks = areas.map((area) => {
      const mask = document.createElement('div')
      mask.className = 'mask'
      Object.assign(mask.style, { left: `${area.x}px`, top: `${area.y}px`, width: `${area.width}px`, height: `${area.height}px` })
      return mask
    })
    this.root.append(...masks)
  }
  endScreenshot() {
    this.panel.style.display = ''
    for (const mask of this.root.querySelectorAll('.mask')) mask.remove()
  }
}
