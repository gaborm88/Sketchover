// Runs in a page that shows a component: copies it, with the files it needs inside the copy.
import { copyOf } from '../plan/copy.ts'

async function dataUrlOf(url: string) {
  const blob = await (await fetch(url)).blob()
  return new Promise<string>((resolve) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.readAsDataURL(blob)
  })
}

/** Files of a served page become data URLs. A recording's files stay relative, for the caller to read from disk. */
async function inline(text: string) {
  // The copy names files from two folders up, as a recording's steps do.
  text = text.replace(/(url\((?:&quot;|["'])?)\.\.\/\.\.\//g, `$1${new URL('../../', document.baseURI).href}`)
  const urls = new Set([...text.matchAll(/url\((?:&quot;|["'])?(https?:\/\/[^"'&)]+)/g)].map(([, url]) => url!))
  for (const url of urls) text = text.replaceAll(url, await dataUrlOf(url))
  return text
}

async function copyVariant(root: Element) {
  const { element, css, fonts } = copyOf(root, 'dm-variant')
  // A block takes the width of its place. Its copy has the width it had where it was copied.
  const block = !getComputedStyle(root).display.startsWith('inline') && root.computedStyleMap().get('width')?.toString() === 'auto'
  return { html: await inline(element.outerHTML), css: await inline(css), fonts: await inline(fonts), block }
}

/** Each shown element that is the outermost one of a named component. */
async function copyComponents(names: string[]) {
  const roots = [...document.querySelectorAll('[data-dm-component]')].filter((el) => {
    const name = el.getAttribute('data-dm-component')!
    return names.includes(name) && el.parentElement?.getAttribute('data-dm-component') !== name && el.getClientRects().length
  })
  return Promise.all(roots.map(async (el) => ({ component: el.getAttribute('data-dm-component')!, ...(await copyVariant(el)) })))
}

Object.assign(window, { dmCopyVariant: copyVariant, dmCopyComponents: copyComponents })
declare global {
  var dmCopyVariant: typeof copyVariant
  var dmCopyComponents: typeof copyComponents
}
