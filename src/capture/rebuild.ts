// Runs in a blank page of a separate headless browser: turns a snapshot back into HTML text.
import { createCache, createMirror, rebuildIntoSandboxedIframe } from 'rrweb-snapshot'
import type { serializedNodeWithId } from '@rrweb/types'
import type { Sheet } from './types.ts'

function toHtml(tree: serializedNodeWithId) {
  const shadowRoots = new Set<ShadowRoot>()
  const { iframe } = rebuildIntoSandboxedIframe(tree, {
    root: document.body,
    hackCss: false,
    cache: createCache(),
    mirror: createMirror(),
    afterAppend: (node) => {
      const root = (node as Element).shadowRoot
      if (root) shadowRoots.add(root)
    },
  })
  const holder = iframe.contentDocument!.createElement('div')
  holder.append(iframe.contentDocument!.documentElement)
  const html = holder.getHTML({ shadowRoots: [...shadowRoots] })
  iframe.remove()
  return html
}

/** The sheet's source text when the page still uses it unchanged, otherwise its current rules. */
function currentCss({ source, rules, runtime }: Sheet) {
  if (rules === null) return source
  if (source !== null) {
    const parsed = new CSSStyleSheet()
    parsed.replaceSync(source)
    if ([...parsed.cssRules].map((rule) => rule.cssText).join('\n') === rules) return source
  }
  return runtime
}

Object.assign(window, { dmRebuild: { toHtml, currentCss } })
declare global {
  var dmRebuild: { toHtml: typeof toHtml; currentCss: typeof currentCss }
}
