// Turns what was read from the page into files that need neither scripts nor network.
import type { attributes as Attributes, serializedNodeWithId } from '@rrweb/types'
import { type Asset, fromDataUrl } from './assets.ts'
import { BAR_TAG } from './bar-tag.ts'
import type { Sheet } from './types.ts'

type Load = (url: string) => Promise<Asset | null>
export type Redact = (text: string) => string

const NODE_ELEMENT = 2
const NODE_TEXT = 3
const DROPPED = ['script', 'noscript', 'base', 'source', 'track', BAR_TAG]
const DROPPED_ATTRIBUTES = ['srcset', 'sizes', 'loading', 'crossorigin', 'integrity', 'nonce', 'ping', 'srcdoc', 'controls', 'poster']
const NEVER_REDACTED = ['id', 'class', 'style', 'for', 'type', 'name', 'data-dm-id', 'data-dm-component']
const BLANK = 'data:,'
// The browser's own focus ring, in the weakest layer because any page style beats it.
const FOCUS_RING =
  '@layer dm-browser { :where([data-dm-focus-visible]) { outline: auto 1px -webkit-focus-ring-color } }\n'

/** Collects the assets one step uses and rewrites references to them. */
export class Freezer {
  assets = new Map<string, Asset>()
  missing = new Set<string>()
  private load: Load
  private redact: Redact
  private pictures: Map<number, string>
  private doc: string
  private lateFonts: string[]
  constructor(options: { load: Load; redact: Redact; pictures: Map<number, string>; doc: string; lateFonts: string[] }) {
    this.load = options.load
    this.redact = options.redact
    this.pictures = options.pictures
    this.doc = options.doc
    this.lateFonts = options.lateFonts
  }

  keep(asset: Asset) {
    this.assets.set(asset.file, asset)
    return `../../assets/${asset.file}`
  }

  private async file(url: string, base: string) {
    if (url.startsWith('data:')) return url
    const { href, hash } = URL.parse(url, base) ?? { href: url, hash: '' }
    const asset = await this.load(hash ? href.slice(0, -hash.length) : href)
    if (asset) return this.keep(asset) + hash
    this.missing.add(href)
    return BLANK
  }

  async css(text: string, base: string) {
    // Show the same font as the page did, however fast the file loads.
    text = text.replace(/@font-face\s*{[^}]*}/g, (rule) => {
      const family = rule.match(/font-family\s*:\s*["']?([^"';}]+)/)?.[1]!.trim() ?? ''
      return this.lateFonts.includes(family) ? '' : rule.replace(/font-display\s*:\s*[a-z]+/, 'font-display:block')
    })
    const urls = [...text.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)/g)]
    const replaced = await Promise.all(
      urls.map(async (match) => {
        const url = match[1] ?? match[2] ?? match[3] ?? ''
        if (!url || url.startsWith('#') || url.startsWith('data:')) return match[0]
        const file = await this.file(url, base)
        // Chromium blocks masks from file:// URLs, so they have to be embedded.
        const declaration = text.slice(0, match.index).match(/[^;{}]*$/)![0].trim()
        const asset = this.assets.get(file.split('/').at(-1)!)
        if (asset && /^(-webkit-)?mask|^shape-outside|^--/.test(declaration))
          return `url("data:${asset.mime};base64,${asset.body.toString('base64')}")`
        return `url("${file}")`
      }),
    )
    let end = 0
    let out = ''
    urls.forEach((match, i) => {
      out += text.slice(end, match.index) + replaced[i]
      end = match.index + match[0].length
    })
    // The frozen page has no focus; saved attributes stand in for it. The pointer still hovers in the plan view.
    return withHoverCopies(out + text.slice(end)).replace(/(?<!\\):(focus-visible|focus-within|focus)(?![-\w])/g, '[data-dm-$1]')
  }

  async stylesheet(sheets: Sheet[], currentCss: (sheet: Sheet) => Promise<string | null>) {
    const parts = await Promise.all(
      sheets.map(async (sheet) => {
        let source = sheet.source
        if (source === null && sheet.href) source = (await this.load(sheet.href))?.body.toString('utf8') ?? null
        if (source === null && sheet.rules === null) this.missing.add(sheet.href ?? 'stylesheet')
        const css = (await currentCss({ ...sheet, source })) ?? ''
        const imported = sheet.rules === null ? await this.imports(css, sheet.base) : ''
        const own = await this.css(css.replace(/@charset[^;]*;/g, '').replace(IMPORT, ''), sheet.base)
        return sheet.conditions.reduceRight((inner, condition) => `${condition} {\n${inner}\n}`, imported + own)
      }),
    )
    return FOCUS_RING + parts.map((css, i) => `/* stylesheet ${i + 1} */\n${css}\n`).join('')
  }

  /** Inlines the imports of a stylesheet the page itself was not allowed to read. */
  private async imports(css: string, base: string): Promise<string> {
    const parts = [...css.matchAll(IMPORT)].map(async (match) => {
      const { href } = new URL(match[1] ?? match[2]!, base)
      const text = (await this.load(href))?.body.toString('utf8')
      if (text === undefined) this.missing.add(href)
      const inner = (await this.imports(text ?? '', href)) + (await this.css((text ?? '').replace(IMPORT, ''), href))
      const media = match[3]!.trim()
      return media ? `@media ${media} {\n${inner}\n}\n` : inner
    })
    return (await Promise.all(parts)).join('')
  }

  /** Rewrites the tree in place. `shadowCss` holds the styles of each shadow root, by host ID. */
  async tree(node: serializedNodeWithId, base: string, shadowCss: Map<number, string>): Promise<void> {
    if (node.type === NODE_TEXT) node.textContent = this.redact(node.textContent)
    if (!('childNodes' in node)) return
    node.childNodes = node.childNodes.filter((child) => child.type !== NODE_ELEMENT || !isDropped(child.tagName, child.attributes))
    const children = node.childNodes.map((child) => this.tree(child, base, shadowCss))
    if (node.type === NODE_ELEMENT) {
      if (node.tagName === 'link' || node.tagName === 'style') {
        // Its rules are in styles.css. The empty element stays, so sibling selectors still match.
        node.tagName = 'style'
        node.attributes = {}
        node.childNodes = []
      }
      node.attributes = await this.attributes(node.tagName, node.id, node.attributes, base)
      const scroll = node.attributes.dm_scroll
      delete node.attributes.dm_scroll
      if (typeof scroll === 'string') {
        const { x, y, w, h, static: isStatic } = JSON.parse(scroll)
        // Without scripts, only an initial scroll target can restore a scroll position.
        if (isStatic && node.tagName !== 'html') addStyle(node.attributes, 'position:relative')
        const style = `all:initial;position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px;visibility:hidden;pointer-events:none;scroll-initial-target:nearest`
        node.childNodes.push(element('dm-scroll', { style }))
      }
      const css = shadowCss.get(node.id)
      if (css) node.childNodes.unshift({ ...element('style', { _cssText: css }), isShadow: true })
    }
    await Promise.all(children)
  }

  private async attributes(tag: string, id: number, from: Attributes, base: string) {
    const out: Attributes = {}
    await Promise.all(
      Object.entries(from).map(async ([name, value]) => {
        if (/^on|^rr_/.test(name) || DROPPED_ATTRIBUTES.includes(name)) return
        if (typeof value !== 'string') {
          if (name !== 'dm_density') out[name] = value
          return
        }
        if (name === 'dm_picture') return
        if (name === 'style') out.style = await this.css(value, base)
        else if (name === 'src' && (tag === 'img' || tag === 'input')) {
          out.src = await this.file(value, base)
          if (typeof from.dm_density === 'number' && from.dm_density !== 1) out.srcset = `${out.src} ${from.dm_density}x`
        } else if (name === 'background' || (/^(xlink:)?href$/.test(name) && tag === 'image')) {
          out[name] = await this.file(value, base)
        } else if (name === 'src' || name === 'data') {
          // Frames, media and plug-ins are kept as pictures.
        } else if (/^(xlink:)?href$/.test(name) && tag === 'use' && !value.startsWith('#')) {
          this.missing.add(URL.parse(value, base)?.href ?? value)
        } else if (!/^\s*javascript:/i.test(value)) {
          out[name] = NEVER_REDACTED.includes(name) ? value : this.redact(value)
        }
      }),
    )
    if (typeof from.dm_picture === 'string') {
      const file = this.keep(fromDataUrl(from.dm_picture))
      addStyle(out, `background:url("${file}") 0 0/100% 100% no-repeat content-box content-box`)
    }
    const picture = this.pictures.get(id)
    if (picture) addStyle(out, picture)
    if (id > 0) out['data-dm-id'] = `${this.doc}-${id}`
    return out
  }
}

const HOVER = /(?<!\\):hover(?![-\w])/
// Strings stay as they are.
const HOVER_OUTSIDE_STRINGS = /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(?<!\\):hover(?![-\w])/g

/** Follows each rule whose selector has `:hover` with a copy for the elements that were hovered when the step was taken. */
function withHoverCopies(css: string) {
  const copies: { at: number; text: string }[] = []
  const open: { start: number; hover: boolean }[] = []
  let start = 0
  for (let i = 0; i < css.length; i++) {
    const char = css[i]
    if (char === '"' || char === "'") {
      for (i++; i < css.length && css[i] !== char; i++) if (css[i] === '\\') i++
    } else if (char === '/' && css[i + 1] === '*') {
      i = css.indexOf('*/', i + 2)
      if (i < 0) break
      i++
    } else if (char === '{') {
      const prelude = css.slice(start, i).replace(/\/\*[^]*?\*\//g, '').trim()
      open.push({ start, hover: !prelude.startsWith('@') && prelude.search(HOVER) >= 0 })
      start = i + 1
    } else if (char === '}' || char === ';') {
      const rule = char === '}' ? open.pop() : null
      if (rule?.hover) copies.push({ at: i + 1, text: `\n${css.slice(rule.start, i + 1).trim().replace(HOVER_OUTSIDE_STRINGS, (_all, string) => string ?? '[data-dm-hover]')}` })
      start = i + 1
    }
  }
  let out = ''
  let end = 0
  for (const copy of copies) {
    out += css.slice(end, copy.at) + copy.text
    end = copy.at
  }
  return out + css.slice(end)
}

const IMPORT = /@import\s+(?:url\(\s*["']?([^"')]+)["']?\s*\)|["']([^"']+)["'])([^;]*);/g

function isDropped(tag: string, attributes: Attributes) {
  if (tag === 'link') return !/\bstylesheet\b/i.test(String(attributes.rel))
  if (tag === 'meta') return 'http-equiv' in attributes || 'charset' in attributes
  return DROPPED.includes(tag)
}

function addStyle(attributes: Attributes, style: string) {
  attributes.style = attributes.style ? `${attributes.style};${style}` : style
}

// rrweb reuses nodes with the same ID, so added elements need unique ones too.
let lastAddedId = 0
function element(tagName: string, attributes: Attributes) {
  return { type: NODE_ELEMENT, tagName, attributes, childNodes: [], id: --lastAddedId } as serializedNodeWithId & { type: 2 }
}
