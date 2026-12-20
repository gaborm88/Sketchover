import { boxOf, componentOf, elementId, isTextField } from '../capture/page.ts'
import { selectorOf } from '../capture/selector.ts'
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
