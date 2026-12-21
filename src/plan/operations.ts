// Runs in a blank page of a headless browser: replays the operations of a plan on copies of the recorded steps.
import { selectorOf } from '../capture/selector.ts'
import { copyOf, type Copy } from './copy.ts'
import type { Applied, ElementOperation, ElementRef, Operation, Placed, Rendered, Replay } from './types.ts'
import { reportOn } from './validate.ts'

type Step = { step: string; removed: boolean; changed: boolean; original: Document; plan: Document }
/** Elements made from "html", which the design system check looks at. */
export type FromHtml = { operation: number; id: string; component: string }

const MAX_TEXT = 80

const texts = new Map<string, Promise<string>>()
const frames = new Map<string, Promise<HTMLIFrameElement>>()
const urlOf = (step: string) => `original/steps/${step}/dom.html`

function textOfStep(step: string) {
  if (!texts.has(step)) texts.set(step, fetch(urlOf(step)).then((response) => response.text()))
  return texts.get(step)!
}

/** The recorded step laid out at its own size, to read computed styles from. */
function frameOf(step: string, { width, height }: { width: number; height: number }) {
  if (!frames.has(step)) {
    const frame = document.createElement('iframe')
    frame.setAttribute('sandbox', 'allow-same-origin')
    frame.style.cssText = `width:${width}px;height:${height}px;border:0`
    frame.src = urlOf(step)
    const loaded = new Promise((resolve) => (frame.onload = resolve))
    frames.set(
      step,
      loaded.then(async () => {
        // Fonts are only requested by a layout, which may come after the load event.
        const doc = frame.contentDocument!
        doc.body.getBoundingClientRect()
        await doc.fonts.ready
        // A copied element has no hover state.
        for (const root of [doc, ...shadowRootsIn(doc)]) for (const el of root.querySelectorAll('[data-dm-hover]')) el.removeAttribute('data-dm-hover')
        return frame
      }),
    )
    document.body.append(frame)
  }
  return frames.get(step)!
}

function* shadowRootsIn(root: Document | ShadowRoot): Generator<ShadowRoot> {
  for (const el of root.querySelectorAll('*')) {
    if (!el.shadowRoot) continue
    yield el.shadowRoot
    yield* shadowRootsIn(el.shadowRoot)
  }
}

function byId(doc: Document, id: string) {
  const selector = `[data-dm-id="${CSS.escape(id)}"]`
  for (const root of [doc, ...shadowRootsIn(doc)]) {
    const found = root.querySelector(selector)
    if (found) return found
  }
  return null
}

const idOf = (el: Element) => el.getAttribute('data-dm-id')!

function toHtml(doc: Document) {
  const shell = (doc.documentElement.cloneNode(false) as Element).outerHTML
  const inner = doc.documentElement.getHTML({ shadowRoots: [...shadowRootsIn(doc)] })
  return (doc.doctype ? '<!DOCTYPE html>\n' : '') + shell.replace(/<\/html>$/, () => `${inner}</html>`)
}

function textOf(el: Element) {
  const words: string[] = []
  const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) words.push(walker.currentNode.nodeValue!)
  return words.join(' ').replace(/\s+/g, ' ').trim()
}

function textsIn(doc: Document) {
  const texts = new Set<string>()
  for (const root of [doc.body, ...shadowRootsIn(doc)]) {
    const walker = doc.createTreeWalker(root)
    while (walker.nextNode()) {
      const node = walker.currentNode
      const text = node instanceof HTMLInputElement ? node.getAttribute('value') : node.nodeType === Node.TEXT_NODE && node.nodeValue
      if (text && text.trim() && node.parentElement?.localName !== 'style') texts.add(text.replace(/\s+/g, ' ').trim())
    }
  }
  return texts
}

function refTo(el: Element, step: Step): ElementRef {
  const recorded = byId(step.original, idOf(el))
  return {
    id: idOf(el),
    tag: el.localName,
    text: textOf(el).slice(0, MAX_TEXT),
    component: el.getAttribute('data-dm-component'),
    selector: recorded && selectorOf(recorded),
  }
}

/** What tells elements at the same place apart. Elements without text are told apart by their attributes. */
const contentOf = (el: Element) =>
  textOf(el) || ['src', 'alt', 'aria-label', 'placeholder', 'name', 'value'].map((name) => el.getAttribute(name)).join('\n')

/** Finds an element of one step in another: by ID within a page load, otherwise by selector, tag and text. */
function locate(from: Step, to: Step, id: string) {
  const same = byId(to.plan, id)
  if (same || from === to) return same
  const recorded = byId(from.original, id)
  if (!recorded || recorded.getRootNode() !== from.original) return null
  const twin = to.original.querySelector(selectorOf(recorded))
  if (!twin || twin.localName !== recorded.localName || contentOf(twin) !== contentOf(recorded)) return null
  return byId(to.plan, idOf(twin))
}

function find(steps: Step[], name: string) {
  const step = steps.find((other) => other.step === name)
  if (!step) throw new Error(`there is no step "${name}", only ${steps.map((other) => other.step).join(', ')}`)
  if (step.removed) throw new Error(`step ${name} was removed from the plan`)
  return step
}

function setText(el: Element, text: unknown) {
  if (typeof text !== 'string') throw new Error('"text" is missing')
  if (el.localName === 'input') return el.setAttribute('value', text)
  el.normalize()
  const own = [...el.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE && node.nodeValue!.trim())
  if (own.length > 1) throw new Error('the element mixes text with other elements; target one of those, or use "replace"')
  if (own.length) own[0]!.nodeValue = own[0]!.nodeValue!.replace(/^(\s*)[^]*?(\s*)$/, (_all, before, after) => before + text + after)
  else if (!el.firstElementChild) el.textContent = text
  else throw new Error(`the element has no text of its own; target one of its children, such as "${idOf(el.firstElementChild)}"`)
}

function place(el: Element, position: unknown, anchor: Element) {
  if (position === 'before') anchor.before(el)
  else if (position === 'after') anchor.after(el)
  else if (position === 'into') anchor.append(el)
  else throw new Error('"position" must be "before", "after" or "into"')
}

/** Markup as one element, with nothing that can run. Styles would change the rest of the page unseen. */
function parse(html: string) {
  const holder = document.implementation.createHTMLDocument().body
  holder.setHTML(html, { sanitizer: new Sanitizer({ removeElements: ['style', 'link', 'meta', 'base', 'template', 'noscript'] }) })
  const element = holder.firstElementChild
  if (!element || holder.childElementCount > 1 || textOf(holder) !== textOf(element)) throw new Error('"html" must be exactly one element')
  for (const el of [element, ...element.querySelectorAll('[data-dm-hover]')]) el.removeAttribute('data-dm-hover')
  return element
}

function fromHtml({ html, component }: { html: string; component: string }, id: string): Copy {
  if (typeof html !== 'string' || typeof component !== 'string' || !component.trim())
    throw new Error('it needs either "from" with a step and an element, "component" with its "props", or "html" with the name of the new "component"')
  const element = parse(html)
  for (const [i, el] of [element, ...element.querySelectorAll('*')].entries()) {
    el.setAttribute('data-dm-id', `${id}-${i + 1}`)
    el.removeAttribute('data-dm-props')
  }
  element.setAttribute('data-dm-component', component.trim())
  return { element, css: '', fonts: '' }
}

/** The width a component gets at its place: that of the replaced element, or the room inside the parent. */
async function widthAt(step: Step, op: ElementOperation, { width, height }: { width: number; height: number }) {
  const frame = document.createElement('iframe')
  frame.setAttribute('sandbox', 'allow-same-origin')
  frame.style.cssText = `width:${width}px;height:${height}px;border:0`
  const base = `<base href="${new URL(urlOf(step.step), location.href).href}">`
  frame.srcdoc = toHtml(step.plan).replace(/<head[^>]*>/, (head) => head + base)
  const loaded = new Promise((resolve) => (frame.onload = resolve))
  document.body.append(frame)
  await loaded
  try {
    const target = byId(frame.contentDocument!, op.target)!
    if (op.op !== 'insert') return target.getBoundingClientRect().width
    const parent = op.position === 'into' ? target : target.parentElement!
    const { paddingLeft, paddingRight } = frame.contentWindow!.getComputedStyle(parent)
    return parent.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight)
  } finally {
    frame.remove()
  }
}

/** Asks for a variant, a story rendered with the props, or a placeholder. A block gets the width of its place. */
async function render(step: Step, op: ElementOperation, component: string, props: Record<string, unknown>, sizes: Sizes): Promise<Rendered> {
  const width = await widthAt(step, op, sizes[step.step]!)
  const rendered = await window.dmRender(component, props, width)
  if (!rendered.block) return rendered
  const root = parse(rendered.html) as HTMLElement
  root.style.setProperty('width', `${width}px`)
  root.style.setProperty('max-width', 'none')
  root.style.setProperty('flex', 'none')
  return { ...rendered, html: root.outerHTML }
}

function fromRendered({ html, css, fonts }: Rendered, id: string, component: string, props: Record<string, unknown>): Copy {
  const element = parse(html.replaceAll('"dm-variant-', `"${id}-`))
  element.setAttribute('data-dm-component', component)
  element.setAttribute('data-dm-props', JSON.stringify(props))
  return { element, css: css.replaceAll('"dm-variant-', `"${id}-`), fonts }
}

const structure = (doc: Document) =>
  [...doc.querySelectorAll('[data-dm-id]')].map((el) => `${idOf(el)} in ${el.parentElement?.getAttribute('data-dm-id')}`).join()

async function applyToElements(steps: Step[], op: ElementOperation, id: string, sizes: Sizes, fromHtmls: FromHtml[]): Promise<Applied> {
  const step = find(steps, op.step)
  if (![undefined, 'step', 'flow'].includes(op.scope)) throw new Error('"scope" must be "step" or "flow"')
  const missing = [op.target, ...(op.op === 'move' ? [op.to] : [])].find((ref) => typeof ref !== 'string' || !byId(step.plan, ref))
  if (missing !== undefined || !op.target) throw new Error(`there is no element "${missing}" in step ${op.step} of the plan`)
  const target = byId(step.plan, op.target)!
  const applied: Applied = { steps: [], target: refTo(target, step) }
  if (op.op === 'move') applied.to = refTo(byId(step.plan, op.to)!, step)

  let added: Copy | null = null
  if (op.op === 'setProps') {
    const placed = target.getAttribute('data-dm-props')
    if (placed === null)
      throw new Error(`<${target.localName}> "${op.target}" was recorded, not placed from a component; use "replace" with "component" and all its "props"`)
    if (!op.props || typeof op.props !== 'object' || Array.isArray(op.props)) throw new Error('"props" must be an object')
    const component = target.getAttribute('data-dm-component')!
    const props = { ...JSON.parse(placed), ...op.props }
    applied.rendered = op.rendered ?? (await render(step, op, component, props, sizes))
    added = fromRendered(applied.rendered, id, component, props)
    applied.added = idOf(added.element)
  } else if (op.op === 'insert' || op.op === 'replace') {
    if ('from' in op) {
      const source = steps.find((other) => other.step === op.from?.step)
      const recorded = source && byId(source.original, op.from.element)
      if (!recorded) throw new Error(`there is no recorded element "${op.from?.element}" in step ${op.from?.step}`)
      const frame = await frameOf(source.step, sizes[source.step]!)
      added = copyOf(byId(frame.contentDocument!, op.from.element)!, id)
      applied.source = refTo(recorded, source)
    } else if ('html' in op || !('props' in op)) {
      added = fromHtml(op as { html: string; component: string }, id)
      fromHtmls.push({ operation: Number(id.slice(2)), id, component: op.component.trim() })
    } else {
      if (!op.props || typeof op.props !== 'object' || Array.isArray(op.props)) throw new Error('"props" must be an object')
      applied.rendered = op.rendered ?? (await render(step, op, op.component, op.props, sizes))
      added = fromRendered(applied.rendered, id, op.component, op.props)
    }
    applied.added = idOf(added.element)
  }

  // Found in all steps before any of them changes.
  const places = (op.scope === 'flow' ? steps.filter((other) => !other.removed) : [step]).flatMap((other) => {
    const el = locate(step, other, op.target)
    const to = op.op === 'move' ? locate(step, other, op.to) : el
    return el && to ? [{ other, el, to }] : []
  })
  for (const { other, el, to } of places) {
    if (op.op !== 'insert' && (['html', 'head', 'body'].includes(el.localName) || el.closest('head')))
      throw new Error(`<${el.localName}> is the page itself, not an element on it`)
    const element = added && other.plan.importNode(added.element, true)
    if (op.op === 'setText') setText(el, op.text)
    else if (op.op === 'remove') el.remove()
    else if (op.op === 'move') {
      if (el.contains(to)) throw new Error('an element cannot be moved next to or into itself')
      place(el, op.position, to)
    } else if (op.op === 'insert') place(element!, op.position, el)
    else el.replaceWith(element!)
    if (added?.css || added?.fonts) {
      const root = element!.getRootNode()
      addStyle(other.plan.head, added.fonts)
      addStyle(root === other.plan ? other.plan.head : (root as ShadowRoot), added.css)
    }
    if (structure(Document.parseHTMLUnsafe(toHtml(other.plan))) !== structure(other.plan))
      throw new Error(`HTML does not allow that element at this place in step ${other.step}`)
    other.changed = true
    applied.steps.push(other.step)
  }
  return applied
}

function addStyle(parent: Element | ShadowRoot, css: string) {
  if (!css) return
  const style = parent.ownerDocument!.createElement('style')
  style.textContent = css
  parent.append(style)
}

async function apply(steps: Step[], op: Operation, id: string, sizes: Sizes, fromHtmls: FromHtml[]): Promise<Applied> {
  switch (op.op) {
    case 'setToken':
      if (typeof op.token !== 'string' || !/^--[\w-]+$/.test(op.token) || typeof op.value !== 'string' || /[<>;{}!\\]/.test(op.value))
        throw new Error('"token" must be the name of a token, such as --name, and "value" a token or a CSS value')
      // Every step, so that a step moved back into the plan has it too.
      for (const step of steps) {
        addStyle(step.plan.head, `:root{${op.token}:${op.value}!important}`)
        step.changed = true
      }
      return { steps: steps.map(({ step }) => step) }
    case 'removeStep':
      find(steps, op.step).removed = true
      if (steps.every((step) => step.removed)) throw new Error('a plan needs at least one step')
      return { steps: [op.step] }
    case 'moveStep': {
      const step = find(steps, op.step)
      const to = find(steps, op.to)
      if (step === to) throw new Error('a step cannot be moved next to itself')
      if (op.position !== 'before' && op.position !== 'after') throw new Error('"position" must be "before" or "after"')
      steps.splice(steps.indexOf(step), 1)
      steps.splice(steps.indexOf(to) + (op.position === 'after' ? 1 : 0), 0, step)
      return { steps: [op.step] }
    }
    case 'setText':
    case 'remove':
    case 'move':
    case 'insert':
    case 'replace':
    case 'setProps':
      return applyToElements(steps, op, id, sizes, fromHtmls)
    default:
      throw new Error('there is no such operation')
  }
}

type Sizes = Record<string, { width: number; height: number }>

/** Design system components in a step. */
function placedIn(doc: Document): Placed[] {
  return [doc, ...shadowRootsIn(doc)].flatMap((root) =>
    [...root.querySelectorAll('[data-dm-props]')].map((el) => ({ id: idOf(el), component: el.getAttribute('data-dm-component')!, props: JSON.parse(el.getAttribute('data-dm-props')!) })),
  )
}

/**
 * The recorded steps plus the operations, in order. Operations from number `known` on are new, and named in errors.
 * With the design system's tokens, it also checks the result.
 */
export async function replay(
  sizes: Sizes, names: string[], operations: Operation[], known: number, tokens: Record<string, string> | null = null,
): Promise<Replay | { error: string }> {
  const steps: Step[] = await Promise.all(
    names.map(async (step) => {
      const html = await textOfStep(step)
      return { step, removed: false, changed: false, original: Document.parseHTMLUnsafe(html), plan: Document.parseHTMLUnsafe(html) }
    }),
  )
  const applied: Applied[] = []
  const fromHtmls: FromHtml[] = []
  for (const [i, op] of operations.entries()) {
    try {
      applied.push(await apply(steps, op, `op${i + 1}`, sizes, fromHtmls))
    } catch (error) {
      return { error: `Operation ${i + 1 - known} (${op?.op}): ${(error as Error).message}` }
    }
  }
  // Elements made from "html" use the tokens, also in steps without the design system's stylesheet. The step's own values win.
  if (tokens)
    for (const { plan } of steps)
      if ([plan, ...shadowRootsIn(plan)].some((root) => fromHtmls.some(({ id }) => root.querySelector(`[data-dm-id="${id}-1"]`))))
        addStyle(plan.head, `:where(:root){${Object.entries(tokens).map(([name, value]) => `${name}:${value}`).join(';')}}`)
  return {
    steps: steps.map(({ step, removed, changed, original, plan }) => {
      const [before, after] = [textsIn(original), textsIn(plan)]
      return {
        step, removed, html: changed ? toHtml(plan) : null, shows: [...after.difference(before)], gone: [...before.difference(after)], placed: placedIn(plan),
      }
    }),
    applied,
    ...(tokens && { report: await reportOn(steps.filter(({ removed }) => !removed), fromHtmls, tokens) }),
  }
}

Object.assign(window, { dmReplay: replay })
declare global {
  var dmReplay: typeof replay
  /** Provided by the plan: resolves a component of the design system. */
  var dmRender: (component: string, props: Record<string, unknown>, width: number) => Promise<Rendered>
}
