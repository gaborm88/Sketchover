import { boxOf, elementId, isTextField } from '../capture/page.ts'
import type { ElementInfo } from '../capture/types.ts'

const ROLES = ['button', 'link', 'radio', 'checkbox', 'switch', 'tab', 'option', 'menuitem', 'menuitemradio', 'menuitemcheckbox', 'treeitem', 'combobox', 'textbox']
const INTERACTIVE = ['a[href]', 'button', 'input', 'select', 'textarea', 'summary', ...ROLES.map((role) => `[role=${role}]`)].join()
const MAX_TEXT = 80

const tidy = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT)

/** The control a label toggles, or the nearest interactive element. */
export function targetOf(node: Element): Element {
  const interactive = node.closest(INTERACTIVE)
  const label = node.closest('label')
  if (label?.control && !(interactive && label.contains(interactive))) return label.control
  return interactive ?? node
}

function typeOf(el: Element) {
  if (isTextField(el)) return 'text field'
  if (el instanceof HTMLInputElement) return ['submit', 'reset', 'image'].includes(el.type) ? 'button' : el.type
  const role = el.getAttribute('role')
  if (role && ROLES.includes(role)) return role
  return el.localName === 'a' ? 'link' : el.localName
}

function visibleText(el: Element) {
  // Never the content of a field.
  if (isTextField(el) || el instanceof HTMLSelectElement) return ''
  return tidy(el instanceof HTMLElement ? el.innerText : el.textContent)
}

/** The label's own words, without the options or text of a control inside it. */
function labelText(label: Element) {
  const copy = label.cloneNode(true) as Element
  for (const control of copy.querySelectorAll('select, textarea, [contenteditable]')) control.remove()
  return copy.textContent
}

function nameOf(el: Element, selector: string) {
  const referenced = (el.getAttribute('aria-labelledby') ?? '').split(/\s+/).map((id) => id && document.getElementById(id)?.textContent)
  const labels = 'labels' in el ? [...((el as HTMLInputElement).labels ?? [])].map(labelText) : []
  const isButton = el instanceof HTMLInputElement && typeOf(el) === 'button'
  const candidates = [
    referenced.join(' '),
    el.getAttribute('aria-label'),
    labels.join(' '),
    isButton ? el.value || el.alt : visibleText(el),
    el.querySelector('img[alt]')?.getAttribute('alt') ?? el.getAttribute('alt'),
    el.getAttribute('title'),
    el.getAttribute('placeholder'),
    el.getAttribute('name'),
  ]
  return candidates.map(tidy).find(Boolean) ?? selector
}

function selectorOf(el: Element): string {
  const root = el.getRootNode() as Document | ShadowRoot
  const unique = (selector: string) => root.querySelectorAll(selector).length === 1
  const path: string[] = []
  for (let node: Element | null = el; node; node = node.parentElement) {
    const id = node.id && `#${CSS.escape(node.id)}`
    const testId = node.getAttribute('data-testid')
    const own = [id, testId && `[data-testid=${CSS.escape(testId)}]`].find((selector) => selector && unique(selector))
    if (own) return [own, ...path].join(' > ')
    const twins = [...(node.parentNode?.children ?? [])].filter((other) => other.localName === node!.localName)
    path.unshift(twins.length > 1 ? `${node.localName}:nth-of-type(${twins.indexOf(node) + 1})` : node.localName)
  }
  return path.join(' > ')
}

type Fiber = { type: unknown; _debugOwner?: Fiber | null }

/** The component that rendered the element. Only React dev builds keep this. */
function componentOf(el: Element): string | null {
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

export function describe(el: Element): ElementInfo {
  const selector = selectorOf(el)
  return {
    type: typeOf(el),
    name: nameOf(el, selector),
    selector,
    text: visibleText(el),
    box: boxOf(el),
    component: componentOf(el),
    elementId: elementId(el),
  }
}
