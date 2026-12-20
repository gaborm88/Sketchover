import { createHash } from 'node:crypto'
import type { BrowserContext, CDPSession, Page } from 'playwright'

export type Asset = { file: string; body: Buffer; mime: string }

const EXTENSIONS: Record<string, string> = {
  'image/svg+xml': 'svg', 'image/jpeg': 'jpg', 'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico',
}
const FETCH_TIMEOUT = 3000

const MIMES: Record<string, string> = {
  svg: 'image/svg+xml', jpg: 'image/jpeg', ico: 'image/x-icon', bin: 'application/octet-stream',
  html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', json: 'application/json',
}

/** The type of a saved file, from its extension. */
export function mimeOf(file: string) {
  const extension = file.split('.').at(-1)!
  return MIMES[extension] ?? `${/^(woff2?|ttf|otf|sfnt|collection)$/.test(extension) ? 'font' : 'image'}/${extension}`
}

export function makeAsset(body: Buffer, mime: string): Asset {
  const extension = EXTENSIONS[mime] ?? /^(?:image|font)\/([\w-]+)$/.exec(mime)?.[1] ?? 'bin'
  return { file: `${createHash('sha256').update(body).digest('hex').slice(0, 16)}.${extension}`, body, mime }
}

/** Reads a page's files: from the browser's own copy when it has one, otherwise over the network. */
export class AssetLoader {
  private fetched = new Map<string, Promise<Asset | null>>()
  private context: BrowserContext
  constructor(context: BrowserContext) {
    this.context = context
  }

  async forPage(page: Page) {
    const cdp = await this.context.newCDPSession(page)
    const { frameTree } = await cdp.send('Page.getResourceTree')
    const mimes = new Map(frameTree.resources.map((r) => [r.url, r.mimeType]))
    const loaded = new Map<string, Promise<Asset | null>>()
    const load = (url: string) => {
      if (!loaded.has(url)) loaded.set(url, this.load(url, page, cdp, frameTree.frame.id, mimes.get(url)))
      return loaded.get(url)!
    }
    return { load, close: () => cdp.detach() }
  }

  private async load(url: string, page: Page, cdp: CDPSession, frameId: string, mime?: string) {
    if (mime) {
      try {
        const { content, base64Encoded } = await cdp.send('Page.getResourceContent', { frameId, url })
        if (content) return makeAsset(Buffer.from(content, base64Encoded ? 'base64' : 'utf8'), mime)
      } catch {
        // The browser has dropped its copy; fetch it again below.
      }
    }
    if (url.startsWith('blob:')) return readBlob(page, url)
    if (!/^https?:/.test(url)) return null
    if (!this.fetched.has(url)) this.fetched.set(url, this.fetch(url, page.url()))
    return this.fetched.get(url)!
  }

  private async fetch(url: string, referer: string) {
    try {
      const response = await this.context.request.get(url, { timeout: FETCH_TIMEOUT, headers: { referer } })
      if (!response.ok()) return null
      return makeAsset(await response.body(), (response.headers()['content-type'] ?? '').split(';')[0]!)
    } catch {
      return null
    }
  }
}

async function readBlob(page: Page, url: string) {
  const dataUrl = await page
    .evaluate(async (blobUrl) => {
      const blob = await (await fetch(blobUrl)).blob()
      return new Promise<string>((resolve) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result as string)
        reader.readAsDataURL(blob)
      })
    }, url)
    .catch(() => null)
  return dataUrl ? fromDataUrl(dataUrl) : null
}

export function fromDataUrl(url: string) {
  const [head, data] = url.split(',') as [string, string]
  return makeAsset(Buffer.from(data, 'base64'), head.slice(5).split(';')[0]!)
}
