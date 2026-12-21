// The page in the plan window: a step, the strip of steps and the chat.
import { selectorOf } from '../capture/selector.ts'
import type { Rect } from '../capture/types.ts'
import type { Annotation, PlanState } from './types.ts'

const CSS_TEXT = `
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  body { margin: 0; height: 100vh; display: grid; grid-template: auto minmax(0, 1fr) auto / minmax(0, 1fr) 360px;
    background: #24262d; color: #f4f4f5; font: 13px/1.45 system-ui, sans-serif; }
  button { font: 600 13px/1 system-ui, sans-serif; color: inherit; background: #33353d; border: 0; border-radius: 7px;
    padding: 8px 12px; cursor: pointer; }
  button:hover { background: #454853; }
  button:disabled { opacity: .45; cursor: default; }
  :focus-visible { outline: 2px solid #8ab4ff; outline-offset: 1px; }
  header { display: flex; align-items: center; gap: 16px; padding: 12px 16px; }
  h1 { flex: 1; display: flex; align-items: center; min-width: 0; margin: 0; font-size: 14px; overflow: hidden; white-space: nowrap; }
  header input { field-sizing: content; min-width: 4ch; max-width: 40ch; padding: 4px 6px; border: 1px solid transparent; border-radius: 6px;
    background: none; color: inherit; font: inherit; }
  header input:hover, header input:focus { border-color: #666a78; background: #17181c; }
  .plan-name { font-weight: 600; }
  h1 small { margin-left: 8px; font-weight: 400; font-size: 13px; color: #b4b7c2; }
  .views { display: flex; padding: 2px; border-radius: 9px; background: #17181c; }
  .views button { background: none; color: #b4b7c2; }
  .views button[aria-pressed=true] { background: #454853; color: #fff; }
  .stage { grid-row: 2; position: relative; margin: 0 16px; overflow: hidden; }
  .step { position: absolute; transform-origin: 0 0; background: #fff; }
  .step iframe, .cover { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; }
  .cover { cursor: crosshair; touch-action: none; }
  .mark { position: absolute; pointer-events: none; border: 2px solid #2f6fed; background: rgb(47 111 237 / .12); }
  .mark b { position: absolute; left: -2px; bottom: 100%; min-width: 22px; padding: 2px 6px; background: #2f6fed; color: #fff; text-align: center; }
  .removed { position: absolute; inset: 0; display: grid; place-items: center; font-size: 15px; color: #d6d8df; }
  .strip { grid-row: 3; display: flex; gap: 10px; margin: 0; padding: 12px 16px; overflow-x: auto; list-style: none; }
  .strip button { display: block; width: 132px; padding: 5px; background: #17181c; text-align: left; font-weight: 400; }
  .strip button[aria-current=step] { box-shadow: 0 0 0 2px #8ab4ff; }
  .strip img { display: block; width: 100%; height: 74px; object-fit: cover; object-position: top; border-radius: 4px; background: #fff; }
  .strip span { display: block; margin-top: 6px; line-height: 1.3; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .strip .gone img { opacity: .3; }
  .strip .gone span { text-decoration: line-through; }
  aside { grid-area: 1 / 2 / 4 / 3; display: flex; flex-direction: column; min-height: 0; background: #17181c; }
  .agent { padding: 14px 16px; color: #b4b7c2; border-bottom: 1px solid #33353d; }
  .agent.working { color: #ffd479; }
  .agent.waiting { color: #8fe0a6; }
  .check { max-height: 40%; overflow-y: auto; padding: 12px 16px; border-bottom: 1px solid #33353d; overflow-wrap: anywhere; }
  .check h2 { margin: 0; font-size: 13px; color: #8fe0a6; }
  .check.failed-check h2 { color: #ff9c9c; }
  .check ul { margin: 6px 0 0; padding-left: 18px; color: #d6d8df; }
  .chat { flex: 1; overflow-y: auto; padding: 16px; }
  .message { margin: 0 0 16px; overflow-wrap: anywhere; }
  .message h2 { margin: 0 0 2px; font-size: 12px; color: #b4b7c2; }
  .message p { margin: 0; white-space: pre-wrap; }
  .message ul { margin: 6px 0 0; padding-left: 18px; color: #b4b7c2; }
  form { padding: 12px 16px 16px; border-top: 1px solid #33353d; }
  .pending { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
  .pending:empty { display: none; }
  .pending button { max-width: 100%; padding: 6px 9px; font-weight: 400; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  textarea { display: block; width: 100%; height: 84px; margin-bottom: 8px; padding: 8px 10px; resize: vertical; border: 1px solid #666a78;
    border-radius: 7px; background: #fff; color: #17181c; font: inherit; }
  .failed { margin: 0 0 8px; color: #ff9c9c; }
  .failed:empty { display: none; }
`
const AGENT = {
  waiting: 'The agent is waiting for your message.',
  working: 'The agent is working…',
  away: 'No agent is listening. Your message waits until one is.',
}
const VIEWS = ['original', 'plan'] as const
type View = (typeof VIEWS)[number]
/** A drag shorter than this is a click. */
const MIN_DRAG = 5
const MAX_TEXT = 200

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') {
  const el = document.createElement(tag)
  el.className = className
  el.textContent = text
  return el
}

const planName = make('input', 'plan-name')
const title = make('h1')
const stepNumber = make('span')
const stepName = make('input')
const stepDetail = make('small')
const removeStep = make('button', '', 'Remove step')
const views = make('div', 'views')
const stage = make('main', 'stage')
const stepBox = make('div', 'step')
const cover = make('div', 'cover')
const marks = make('div')
const hover = make('div', 'mark')
const removed = make('div', 'removed', 'This step is removed in the plan.')
const strip = make('ol', 'strip')
const agent = make('div', 'agent')
const check = make('section', 'check')
const chat = make('div', 'chat')
const form = make('form')
const pendingList = make('div', 'pending')
const failure = make('p', 'failed')
const input = make('textarea')
const submit = make('button', '', 'Send')

const frames = Object.fromEntries(
  VIEWS.map((name) => {
    const frame = make('iframe')
    // Scripts stay off, but this page can read the frame.
    frame.setAttribute('sandbox', 'allow-same-origin')
    frame.title = name === 'plan' ? 'Plan' : 'Original'
    frame.tabIndex = -1
    frame.onload = () => {
      const { scrollX, scrollY } = frame.contentWindow!
      starts[name] = { x: scrollX, y: scrollY }
      frame.contentWindow!.addEventListener('scroll', () => renderMarks())
      renderMarks()
    }
    return [name, frame]
  }),
) as Record<View, HTMLIFrameElement>
/** Where each frame was scrolled to when it was recorded. Boxes are relative to that. */
const starts = { original: { x: 0, y: 0 }, plan: { x: 0, y: 0 } }

let state: PlanState | null = null
let current = ''
let view: View = 'plan'
let pending: Annotation[] = []
let dragStart: { x: number; y: number } | null = null

const stepNow = () => state?.steps.find(({ step }) => step === current)

function scrolled() {
  const { scrollX, scrollY } = frames[view].contentWindow!
  return { x: scrollX - starts[view].x, y: scrollY - starts[view].y }
}

function elementAt(x: number, y: number) {
  let el = frames[view].contentDocument?.elementFromPoint(x, y) ?? null
  while (el?.shadowRoot) {
    const inner = el.shadowRoot.elementFromPoint(x, y)
    if (!inner || inner === el) break
    el = inner
  }
  return el
}

const parentOf = (el: Element) => el.parentElement ?? ((el.getRootNode() as ShadowRoot).host as Element | undefined) ?? null

function rectOf(a: { x: number; y: number }, b: { x: number; y: number }): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) }
}

function annotate(kind: Annotation['kind'], area: Rect) {
  let el = elementAt(area.x + area.width / 2, area.y + area.height / 2)
  const contains = ({ left, top, right, bottom }: DOMRect) =>
    left <= area.x && top <= area.y && right >= area.x + area.width && bottom >= area.y + area.height
  while (el && (!el.hasAttribute('data-dm-id') || (kind === 'area' && parentOf(el) && !contains(el.getBoundingClientRect())))) el = parentOf(el)
  if (!el) return
  const { x, y, width, height } = kind === 'area' ? area : el.getBoundingClientRect()
  const by = scrolled()
  pending.push({
    kind,
    step: current,
    view,
    elementId: el.getAttribute('data-dm-id'),
    selector: selectorOf(el),
    text: ((el as HTMLElement).innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT),
    component: el.getAttribute('data-dm-component'),
    box: { x: x + by.x, y: y + by.y, width, height },
  })
  renderPending()
  input.focus()
}

const labelOf = ({ kind, step, text, component }: Annotation) =>
  `${kind === 'area' ? 'Area' : component || 'Element'}${text ? ` “${text.slice(0, 40)}”` : ''} · step ${step}`

function placeMark(mark: HTMLElement, { x, y, width, height }: Rect) {
  Object.assign(mark.style, { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` })
}

function renderMarks() {
  marks.replaceChildren()
  for (const [i, annotation] of pending.entries()) {
    if (annotation.step !== current || annotation.view !== view) continue
    const mark = make('div', 'mark')
    mark.append(make('b', '', String(i + 1)))
    const by = scrolled()
    placeMark(mark, { ...annotation.box, x: annotation.box.x - by.x, y: annotation.box.y - by.y })
    marks.append(mark)
  }
}

function renderPending() {
  pendingList.replaceChildren(
    ...pending.map((annotation, i) => {
      const button = make('button', '', `${i + 1} ${labelOf(annotation)} ×`)
      button.type = 'button'
      button.title = 'Remove this annotation'
      button.onclick = () => {
        pending.splice(i, 1)
        renderPending()
      }
      return button
    }),
  )
  renderMarks()
}

function fit() {
  const step = stepNow()
  if (!step) return
  const { width, height } = step.viewport
  const scale = Math.min(1, stage.clientWidth / width, stage.clientHeight / height)
  const left = Math.max(0, Math.round((stage.clientWidth - width * scale) / 2))
  Object.assign(stepBox.style, { width: `${width}px`, height: `${height}px`, left: `${left}px`, transform: `scale(${scale})` })
}

function renderStep() {
  const step = stepNow()
  if (!step) return
  stepNumber.textContent = current
  stepName.setAttribute('aria-label', `Name of step ${current}`)
  if (document.activeElement !== stepName) stepName.value = step.title
  stepDetail.textContent = step.detail
  removeStep.disabled = step.removed
  for (const button of views.children) button.setAttribute('aria-pressed', String((button as HTMLButtonElement).value === view))
  for (const name of VIEWS) {
    const url = `${name}/steps/${current}/dom.html?${name === 'plan' ? step.version : 0}`
    if (frames[name].getAttribute('src') !== url) frames[name].src = url
    frames[name].style.visibility = name === view ? 'visible' : 'hidden'
  }
  hover.hidden = true
  stepBox.hidden = step.removed && view === 'plan'
  removed.hidden = !stepBox.hidden
  fit()
  renderMarks()
}

function show(step: string, next: View) {
  current = step
  view = next
  render()
}

function renderStrip() {
  strip.replaceChildren(
    ...state!.steps.map(({ step, title, removed, version }) => {
      const item = make('li')
      const button = make('button', removed ? 'gone' : '')
      const picture = make('img')
      picture.src = `plan/steps/${step}/screenshot.png?${version}`
      picture.alt = ''
      button.append(picture, make('span', '', `${step} ${title}`), make('span', '', removed ? 'Removed' : version ? 'Changed' : 'As recorded'))
      if (step === current) button.setAttribute('aria-current', 'step')
      button.onclick = () => show(step, view)
      item.append(button)
      return item
    }),
  )
}

function renderChat() {
  agent.textContent = AGENT[state!.agent]
  agent.className = `agent ${state!.agent}`
  if (chat.childElementCount === state!.messages.length) return
  chat.replaceChildren(
    ...state!.messages.map(({ from, text, annotations, changes }) => {
      const message = make('article', 'message')
      message.append(make('h2', '', from === 'user' ? 'You' : 'Agent'), make('p', '', text))
      const items = [...annotations.map((annotation, i) => `${i + 1} ${labelOf(annotation)}`), ...changes]
      const list = make('ul')
      list.append(...items.map((item) => make('li', '', item)))
      if (items.length) message.append(list)
      return message
    }),
  )
  chat.scrollTop = chat.scrollHeight
}

function renderCheck() {
  const report = state!.check
  check.hidden = !report
  if (!report) return
  check.className = report.ok ? 'check' : 'check failed-check'
  const at = ({ operation, step, element }: { operation?: number; step?: string; element?: string }) =>
    [operation && `operation ${operation}`, step && `step ${step}`, element].filter(Boolean).join(', ')
  const items = [
    ...report.problems.map((problem) => `${at(problem)}: ${problem.message}`),
    ...report.newComponents.map(({ component, steps }) => `New component ${component}, in steps ${steps.join(', ')}`),
  ]
  const list = make('ul')
  list.append(...items.map((item) => make('li', '', item)))
  const problems = report.problems.length
  check.replaceChildren(make('h2', '', report.ok ? 'Design system check passed' : `Design system check: ${problems} problem${problems > 1 ? 's' : ''}`))
  if (items.length) check.append(list)
}

function render() {
  if (document.activeElement !== planName) planName.value = state!.plan
  document.title = `Plan: ${state!.plan}`
  renderStep()
  renderStrip()
  renderCheck()
  renderChat()
}

async function post(path: string, body: unknown) {
  const response = await fetch(path, { method: 'POST', body: JSON.stringify(body) })
  if (!response.ok) throw new Error((await response.json()).error)
}

/** A name that is saved when the field loses focus or Enter is pressed. Escape puts the saved name back. */
function nameField(field: HTMLInputElement, saved: () => string, save: (name: string) => Promise<void>) {
  field.onkeydown = (event) => {
    if (event.key === 'Escape') field.value = saved()
    if (event.key === 'Enter' || event.key === 'Escape') field.blur()
  }
  field.onchange = async () => {
    const name = field.value.trim()
    if (!name || name === saved()) return void (field.value = saved())
    try {
      await save(name)
      failure.textContent = ''
    } catch (error) {
      field.value = saved()
      failure.textContent = `The name was not changed. ${(error as Error).message}`
    }
  }
}

async function sendMessage() {
  const text = input.value.trim()
  if (!text || submit.disabled) return
  submit.disabled = true
  try {
    const response = await fetch('message', { method: 'POST', body: JSON.stringify({ text, annotations: pending }) })
    if (!response.ok) throw new Error((await response.json()).error)
    input.value = ''
    pending = []
    failure.textContent = ''
    renderPending()
  } catch (error) {
    failure.textContent = `The message was not sent. ${(error as Error).message}`
  }
  submit.disabled = false
}

const at = ({ offsetX: x, offsetY: y }: MouseEvent) => ({ x, y })
cover.onpointerdown = (event) => {
  if (event.button !== 0) return
  dragStart = at(event)
  cover.setPointerCapture(event.pointerId)
}
cover.onpointermove = (event) => {
  const point = at(event)
  const box = dragStart ? rectOf(dragStart, point) : elementAt(point.x, point.y)?.getBoundingClientRect()
  hover.hidden = !box
  if (box) placeMark(hover, box)
}
cover.onpointerup = (event) => {
  if (!dragStart) return
  const area = rectOf(dragStart, at(event))
  dragStart = null
  hover.hidden = true
  const dragged = Math.max(area.width, area.height) >= MIN_DRAG
  annotate(dragged ? 'area' : 'element', dragged ? area : { ...at(event), width: 0, height: 0 })
}
cover.onpointerleave = () => (hover.hidden = !dragStart)
cover.onwheel = (event) => {
  const { x, y } = at(event)
  let el = elementAt(x, y)
  const scrolls = (el: Element) => el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY)
  while (el && !scrolls(el)) el = parentOf(el)
  ;(el ?? frames[view].contentWindow!).scrollBy(event.deltaX, event.deltaY)
  hover.hidden = true
}

views.append(
  ...VIEWS.map((name) => {
    const button = make('button', '', name === 'plan' ? 'Plan' : 'Original')
    button.value = name
    button.onclick = () => show(current, name)
    return button
  }),
)
planName.setAttribute('aria-label', 'Plan name')
planName.title = 'Rename the plan'
stepName.title = 'Rename the step'
nameField(planName, () => state!.plan, (name) => post('rename', { name }))
nameField(stepName, () => stepNow()!.title, (title) => post('renameStep', { step: current, title }))
removeStep.onclick = async () => {
  const step = current
  if (!confirm(`Remove step ${step} from the plan? It cannot come back.`)) return
  try {
    await post('removeStep', { step })
  } catch (error) {
    failure.textContent = `The step was not removed. ${(error as Error).message}`
  }
}
agent.role = 'status'
chat.role = 'log'
chat.tabIndex = 0
input.placeholder = 'Click an element or drag an area, then say what to change'
input.setAttribute('aria-label', 'Message')
input.onkeydown = (event) => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return
  event.preventDefault()
  void sendMessage()
}
form.onsubmit = (event) => {
  event.preventDefault()
  void sendMessage()
}
const sheet = new CSSStyleSheet()
sheet.replaceSync(CSS_TEXT)
document.adoptedStyleSheets = [sheet]
const header = make('header')
const aside = make('aside')
title.append(stepNumber, stepName, stepDetail)
header.append(planName, title, removeStep, views)
stepBox.append(frames.original, frames.plan, marks, hover, cover)
stage.append(stepBox, removed)
form.append(pendingList, failure, input, submit)
aside.append(agent, check, chat, form)
document.body.append(header, stage, strip, aside)
new ResizeObserver(fit).observe(stage)

const events = new EventSource('events')
events.onmessage = ({ data }) => {
  const next = JSON.parse(data) as PlanState
  const versionOf = (other: PlanState | null) => other?.steps.find(({ step }) => step === current)?.version
  if (!state) current = next.steps[0]!.step
  else if (versionOf(state) !== versionOf(next)) view = 'plan'
  state = next
  submit.disabled = false
  render()
}
events.onerror = () => {
  submit.disabled = true
  agent.className = 'agent'
  agent.textContent = 'The plan is closed. Open it again with "sketchover plan".'
}
