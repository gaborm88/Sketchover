// Runs inside the recorded page: watches the DOM and reads it.
import { createMirror, snapshot } from 'rrweb-snapshot'
import type { serializedElementNodeWithId } from '@rrweb/types'
import type { PageSnapshot, Rect, Sheet, Typed } from './types.ts'

const doc = crypto.randomUUID().slice(0, 6)
// Kept for the life of the document, so an element has the same ID in every step.
const mirror = createMirror()
export const elementId = (el: Element) => (mirror.getId(el) > 0 ? `${doc}-${mirror.getId(el)}` : null)

let lastChange = 0
let version = 0
const observer = new MutationObserver((records) => {
  // Direct children of <html> are the bar, and styles Playwright adds while taking a screenshot.
  if (records.every((r) => r.target === document.documentElement && r.type === 'childList')) return
  lastChange = performance.now()
  version++
})
observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
export const getVersion = () => version

// Chromium loses declarations when it prints `padding: var(--x); padding-left: 0`, so keep the
// text that CSS-in-JS libraries insert.
const insertedRules = new WeakMap<CSSRule, string>()
const insertRule = CSSStyleSheet.prototype.insertRule
CSSStyleSheet.prototype.insertRule = function (text, index = 0) {
  const at = insertRule.call(this, text, index)
  insertedRules.set(this.cssRules[at], text)
  return at
}

/** Whether rules were inserted before this script ran, and lost a declaration. Chromium prints those as `padding-top: ;`. */
export const hasLostStyles = () => rootSheets(document).some(({ source, href, rules }) => !source && !href && /[{;] *[a-z][\w-]*: *;/.test(rules ?? ''))

const typedKeys = new WeakMap<Element, string>()
export const typed: Typed = {}
export function rememberTyped(field: HTMLElement) {
  if (!typedKeys.has(field)) typedKeys.set(field, crypto.randomUUID())
  typed[typedKeys.get(field)!] = fieldValue(field)
}
/** Keeps the value typed so far, because the page may still show it after the field has changed. */
export function keepTyped(field: HTMLElement) {
  typedKeys.delete(field)
}

const NOT_TEXT = ['button', 'submit', 'reset', 'image', 'checkbox', 'radio', 'file', 'hidden', 'range', 'color']
export function isTextField(el: Node): el is HTMLElement {
  return (
    el instanceof HTMLTextAreaElement ||
    (el instanceof HTMLInputElement && !NOT_TEXT.includes(el.type)) ||
    (el instanceof HTMLElement && el.isContentEditable && !el.parentElement?.isContentEditable)
  )
}
export const fieldValue = (el: HTMLElement) =>
  el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el.value : (el.textContent ?? '')

/** Resolves once the DOM has been quiet for `quiet` ms and its resources are in, or after `limit` ms. */
export async function settle(quiet: number, limit: number) {
  const start = performance.now()
  while (performance.now() - start < limit) {
    const now = performance.now()
    if (
      now - Math.max(lastChange, start) >= quiet &&
      document.readyState === 'complete' &&
      document.fonts.status === 'loaded' &&
      [...document.images].every((img) => img.complete || img.loading === 'lazy')
    )
      return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

function readSheets(sheet: CSSStyleSheet, inherited: string[] = []): Sheet[] {
  if (sheet.disabled) return []
  const conditions = sheet.media.length ? [...inherited, `@media ${sheet.media.mediaText}`] : inherited
  const owner = sheet.ownerNode
  const own: Sheet = {
    source: owner instanceof Element && owner.localName === 'style' ? owner.textContent : null,
    href: sheet.href,
    base: sheet.href ?? document.baseURI,
    rules: null,
    runtime: null,
    conditions,
  }
  let rules: CSSRule[]
  try {
    rules = [...sheet.cssRules]
  } catch {
    return [own]
  }
  const before: Sheet[] = []
  const lastImport = rules.findLastIndex((rule) => rule instanceof CSSImportRule)
  for (const rule of rules.slice(0, lastImport + 1)) {
    if (!(rule instanceof CSSImportRule)) {
      // A layer order statement in front of an import.
      before.push({ ...own, source: rule.cssText, href: null })
    } else if (rule.styleSheet) {
      const wrap = [...conditions]
      if (rule.supportsText) wrap.push(`@supports ${rule.supportsText.startsWith('(') ? rule.supportsText : `(${rule.supportsText})`}`)
      if (rule.layerName !== null) wrap.push(`@layer ${rule.layerName}`)
      before.push(...readSheets(rule.styleSheet, wrap))
    }
  }
  const rest = rules.filter((rule) => !(rule instanceof CSSImportRule))
  own.rules = rest.map((rule) => rule.cssText).join('\n')
  own.runtime = rest.map((rule) => insertedRules.get(rule) ?? rule.cssText).join('\n')
  return [...before, own]
}
const rootSheets = (root: Document | ShadowRoot) =>
  [...root.styleSheets, ...root.adoptedStyleSheets].flatMap((sheet) => readSheets(sheet))

function rect(r: DOMRect): Rect {
  return { x: r.x, y: r.y, width: r.width, height: r.height }
}
export const boxOf = (el: Element) => rect(el.getBoundingClientRect())

/** How many image pixels the browser draws per CSS pixel, for images picked from a srcset. */
function density(img: HTMLImageElement) {
  const sets = [img.srcset, ...[...(img.closest('picture')?.querySelectorAll('source') ?? [])].map((s) => s.srcset)]
  for (const candidate of sets.join(', ').split(/,\s+/)) {
    const [url, descriptor = '1x'] = candidate.trim().split(/\s+/)
    if (!url || new URL(url, document.baseURI).href !== img.currentSrc) continue
    const value = parseFloat(descriptor)
    return descriptor.endsWith('w') ? value / img.naturalWidth : value
  }
  return 1
}

/** Null for a canvas that cannot be read: cross-origin content, or WebGL that reads back as blank. */
function canvasImage(canvas: HTMLCanvasElement) {
  const blank = document.createElement('canvas')
  blank.width = canvas.width
  blank.height = canvas.height
  try {
    const image = canvas.toDataURL()
    return image === blank.toDataURL() ? null : image
  } catch {
    return null
  }
}

const unquoted = (family: string) => family.replace(/^["']|["']$/g, '')

/** The browser never switches to an optional font that loads late, and does not say so. Measuring text does. */
function lateFonts() {
  const context = document.createElement('canvas').getContext('2d')!
  const text = [...new Set(document.body.innerText)].join('')
  const width = (face: FontFace, families: string) => {
    context.font = `${face.style} ${face.weight.split(' ')[0]} 40px ${families}`
    return context.measureText(text).width
  }
  return [...document.fonts]
    .filter((face) => face.status === 'loaded' && ['optional', 'fallback'].includes(face.display))
    .filter((face) => ['serif', 'monospace'].every((other) => width(face, other) === width(face, `"${unquoted(face.family)}", ${other}`)))
    .map((face) => unquoted(face.family))
}

type Fiber = { type: unknown; _debugOwner?: Fiber | null }

/** The component that rendered the element. Only React dev builds keep this. */
export function componentOf(el: Element): string | null {
  const key = Object.keys(el).find((name) => name.startsWith('__reactFiber$'))
  let owner = key ? (el as unknown as Record<string, Fiber>)[key]!._debugOwner : null
  for (; owner; owner = owner._debugOwner) {
    const type = owner.type as { displayName?: string; name?: string; render?: { displayName?: string; name?: string } } | null
    const name = type?.displayName || type?.name || type?.render?.displayName || type?.render?.name
    // Styling wrappers say nothing about the app's own components.
    if (name && !/^(styled\.|Styled\(|Emotion)/.test(name)) return name
  }
  return null
}

const STATES = ['hover', 'focus', 'focus-visible', 'focus-within']

export function read(maskInputs: boolean): PageSnapshot {
  const shadowSheets: PageSnapshot['shadowSheets'] = {}
  const pictures: PageSnapshot['pictures'] = []

  // rrweb reads attributes; this adds the state that lives only in the running page.
  const onSerialize = (node: Node) => {
    const saved = mirror.getMeta(node)!
    if (node instanceof Text) {
      if (maskInputs && node.parentElement?.isContentEditable && 'textContent' in saved)
        saved.textContent = saved.textContent.replace(/\S/g, '*')
      return
    }
    if (!(node instanceof Element)) return
    const { attributes } = saved as serializedElementNodeWithId
    const component = componentOf(node)
    if (component) attributes['data-dm-component'] = component
    for (const state of STATES) if (node.matches(`:${state}`)) attributes[`data-dm-${state}`] = ''
    if (node.scrollTop || node.scrollLeft) {
      const { scrollLeft: x, scrollTop: y, clientWidth: w, clientHeight: h } = node
      attributes.dm_scroll = JSON.stringify({ x, y, w, h, static: getComputedStyle(node).position === 'static' })
    }
    if (node.shadowRoot) shadowSheets[saved.id] = rootSheets(node.shadowRoot)
    if (node instanceof HTMLInputElement && ['radio', 'checkbox'].includes(node.type)) {
      if (node.checked) attributes.checked = ''
      else delete attributes.checked
    } else if (isTextField(node) && 'value' in node) {
      const value = fieldValue(node)
      if (!value) delete attributes.value
      else if (maskInputs) attributes.value = '*'.repeat(value.length)
    }
    if (node instanceof HTMLImageElement && node.currentSrc) {
      attributes.src = node.currentSrc
      attributes.dm_density = density(node)
    }
    if (node instanceof HTMLCanvasElement) {
      // With scripts off, browsers lay a canvas out as an ordinary box, without a size of its own.
      const { width, height, display } = getComputedStyle(node)
      const box = `width:${width};height:${height};display:${display === 'inline' ? 'inline-block' : display}`
      attributes.style = attributes.style ? `${attributes.style};${box}` : box
      const image = canvasImage(node)
      if (image) attributes.dm_picture = image
      else pictures.push({ id: saved.id, box: boxOf(node) })
    } else if (node instanceof HTMLIFrameElement || node instanceof HTMLVideoElement) {
      pictures.push({ id: saved.id, box: boxOf(node) })
    }
  }
  const tree = snapshot(document, { mirror, inlineStylesheet: false, onSerialize })
  if (!tree) throw new Error('The page could not be read')
  // rrweb adds and removes an <iframe> while reading. That is not a change of the page.
  observer.takeRecords()
  return {
    tree,
    doc,
    sheets: rootSheets(document),
    shadowSheets,
    pictures,
    lateFonts: lateFonts(),
    quirks: document.compatMode === 'BackCompat',
    url: location.href,
    title: document.title,
    viewport: { width: innerWidth, height: innerHeight },
    typed,
    version,
  }
}

function* allNodes(root: Node): Generator<Node> {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    yield node
    if (node instanceof Element && node.shadowRoot) yield* allNodes(node.shadowRoot)
  }
}

/** The areas of a screenshot to cover: filled text fields, and typed values repeated on the page. */
export function maskedAreas(values: string[]): Rect[] {
  const areas: Rect[] = []
  for (const node of allNodes(document.body)) {
    if (isTextField(node)) {
      if (fieldValue(node)) areas.push(boxOf(node))
    } else if (node instanceof Text) {
      const text = node.data.toLowerCase()
      if (!values.some((value) => text.includes(value.toLowerCase()))) continue
      const select = node.parentElement?.closest('select')
      const range = document.createRange()
      range.selectNode(node)
      areas.push(...(select ? [boxOf(select)] : [...range.getClientRects()].map(rect)))
    }
  }
  return areas.filter((area) => area.width && area.height)
}
