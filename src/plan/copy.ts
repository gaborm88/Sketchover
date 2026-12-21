// Copies an element so that it looks the same on a page with other stylesheets.

/** `css` belongs next to the element, `fonts` in the document's head. */
export type Copy = { element: Element; css: string; fonts: string }

// Logical properties repeat the physical ones, and a copy does not move.
const LEFT_OUT = /(^|-)(inline|block)(-|$)|^(animation|transition)/
const DROPPED = ['style', 'script', 'link', 'noscript']

export function copyOf(source: Element, id: string): Copy {
  const doc = source.ownerDocument
  const view = doc.defaultView!
  const folder = new URL('../../', doc.baseURI).href
  const families = new Set<string>()
  let count = 0

  // What every property is without any style. Read inside an unstyled box, because flex and grid change their children.
  const box = doc.createElement('div')
  const plain = doc.createElement('div')
  box.style.all = plain.style.all = 'initial'
  box.append(plain)
  doc.documentElement.append(box)
  const defaults = new Map([...view.getComputedStyle(plain)].map((name) => [name, valueOf(plain, name)]))
  box.remove()

  /** The computed value, which unlike the used one keeps `auto`, `1fr` and percentages. */
  function valueOf(el: Element, name: string) {
    return el.computedStyleMap().get(name)?.toString() ?? view.getComputedStyle(el).getPropertyValue(name)
  }

  function styleOf(read: (name: string) => string, names: CSSStyleDeclaration) {
    const declarations = ['all:initial']
    for (const name of names) {
      if (LEFT_OUT.test(name)) continue
      const value = read(name)
      if (name === 'font-family') families.add(value)
      if (value !== defaults.get(name)) declarations.push(`${name}:${value.replaceAll(folder, '../../')}`)
    }
    return declarations
  }

  function copyInto(parent: Element | ShadowRoot, nodes: NodeListOf<ChildNode>, rules: string[]) {
    for (const node of nodes) {
      if (node.nodeType === Node.TEXT_NODE) parent.append(node.cloneNode())
      else if (node.nodeType === Node.ELEMENT_NODE) {
        const copied = copyElement(node as Element, rules)
        if (copied) parent.append(copied)
      }
    }
  }

  function copyElement(el: Element, rules: string[]): Element | null {
    const used = view.getComputedStyle(el)
    if (DROPPED.includes(el.localName) || (el !== source && used.display === 'none')) return null
    const copy = el.cloneNode(false) as Element
    const copyId = `${id}-${++count}`
    copy.setAttribute('data-dm-id', copyId)
    copy.removeAttribute('class')
    // It would otherwise join, and change, a group of radio buttons on the page.
    if (copy.getAttribute('type') === 'radio') copy.removeAttribute('name')
    const style = styleOf((name) => {
      const value = valueOf(el, name)
      return el === source && value.includes('%') ? used.getPropertyValue(name) : value
    }, used)
    // The space around the copy must not change its size. An inline element has none.
    if (el === source && used.width.endsWith('px')) {
      // Layout works in 1/64 px. Rounding down would wrap the text.
      const width = Math.ceil(parseFloat(used.width) * 64) / 64
      style.push(`width:${width}px`, 'max-width:none', 'flex:none')
      if (!/px$/.test(valueOf(el, 'height'))) style.push(`min-height:${used.height}`)
    }
    copy.setAttribute('style', style.join(';'))
    for (const pseudo of ['::before', '::after', '::placeholder']) {
      const own = view.getComputedStyle(el, pseudo)
      if (pseudo === '::placeholder' ? !el.hasAttribute('placeholder') : ['none', 'normal'].includes(own.content)) continue
      const declarations = styleOf((name) => own.getPropertyValue(name), own)
      rules.push(`[data-dm-id="${copyId}"][data-dm-id]${pseudo}{${declarations.map((one) => `${one}!important`).join(';')}}`)
    }
    if (el.shadowRoot) {
      const root = copy.attachShadow({ mode: 'open', clonable: true })
      const inner: string[] = []
      copyInto(root, el.shadowRoot.childNodes, inner)
      const sheet = doc.createElement('style')
      sheet.textContent = inner.join('\n')
      root.append(sheet)
    }
    copyInto(copy, el.childNodes, rules)
    return copy
  }

  // The page must not add parts that the source does not have.
  const none = ['::before', '::after'].map((pseudo) => `[data-dm-id^="${id}-"]${pseudo}`).join()
  const rules = [`${none}{content:none!important}`]
  const element = copyElement(source, rules)!
  return { element, css: rules.join('\n'), fonts: fontFaces([...doc.styleSheets], [...families].join(), doc.baseURI, folder).join('\n') }
}

/** Font files are named from the copy's own place: relative to the recording, otherwise in full. */
function fontFaces(sheets: { cssRules: CSSRuleList }[], families: string, base: string, folder: string): string[] {
  return sheets.flatMap(({ cssRules }) =>
    [...cssRules].flatMap((rule) => {
      if (rule.constructor.name === 'CSSFontFaceRule') {
        const family = (rule as CSSFontFaceRule).style.getPropertyValue('font-family').replace(/^["']|["']$/g, '')
        const from = rule.parentStyleSheet?.href ?? base
        const text = rule.cssText.replace(/url\("([^"]+)"\)/g, (_all, url) => `url("${new URL(url, from).href.replace(folder, '../../')}")`)
        return families.includes(family) ? [text] : []
      }
      return 'cssRules' in rule ? fontFaces([rule as CSSGroupingRule], families, base, folder) : []
    }),
  )
}
