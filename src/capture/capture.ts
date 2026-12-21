import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type Browser, type BrowserContext, chromium, type Page, type Request } from 'playwright'
import { build } from 'esbuild'
import { type Asset, AssetLoader, makeAsset } from './assets.ts'
import { Freezer, type Redact } from './freeze.ts'
import type { Interaction, PageSnapshot, Typed } from './types.ts'

const QUIET_MS = 500
/** A page that never goes quiet is captured after this long. */
const SETTLE_LIMIT_MS = 3000
/** From the interaction to the step being on disk. */
export const STEP_LIMIT_MS = 5000
const SCREENSHOT_TIMEOUT_MS = 5000
/** Shorter values are masked in their field only: "2" or "no" would match unrelated text everywhere. */
const MIN_REPEATED_LENGTH = 3

/** A step held in memory, ready to be written. */
export type Capture = {
  screenshot: Buffer
  html: string
  css: string
  assets: Asset[]
  missing: string[]
  url: string
  title: string
  viewport: { width: number; height: number }
}

export async function bundle(entry: string) {
  const result = await build({ entryPoints: [entry], bundle: true, write: false, format: 'iife', target: 'chrome140' })
  return result.outputFiles[0]!.text
}

export class Capturer {
  readonly typed: Typed = {}
  private loader: AssetLoader
  private browser: Browser
  private rebuilder: Page
  private maskInputs: boolean
  private navigations = new Map<Page, Request>()

  private constructor(context: BrowserContext, browser: Browser, rebuilder: Page, maskInputs: boolean) {
    this.loader = new AssetLoader(context)
    this.browser = browser
    this.rebuilder = rebuilder
    this.maskInputs = maskInputs
    for (const page of context.pages()) this.watchNavigations(page)
    context.on('page', (page) => this.watchNavigations(page))
  }

  private watchNavigations(page: Page) {
    const isOurs = (request: Request) => request.isNavigationRequest() && request.frame() === page.mainFrame()
    const ended = (request: Request) => {
      if (this.navigations.get(page) === request) this.navigations.delete(page)
    }
    page.on('request', (request) => isOurs(request) && this.navigations.set(page, request))
    page.on('requestfinished', ended)
    page.on('requestfailed', ended)
  }

  static async create(context: BrowserContext, maskInputs: boolean) {
    const [browser, script] = await Promise.all([
      chromium.launch(),
      bundle(join(import.meta.dirname, 'rebuild.ts')),
    ])
    const rebuilder = await browser.newPage({ offline: true })
    await rebuilder.addScriptTag({ content: script })
    return new Capturer(context, browser, rebuilder, maskInputs)
  }

  close() {
    return this.browser.close()
  }

  /** Waits for the page to react to what just happened. Network activity alone does not count. */
  private async settle(page: Page, deadline: number) {
    while (Date.now() < deadline) {
      if (!this.navigations.has(page)) {
        const settled = await Promise.race([
          page
            .evaluate(([quiet, limit]) => window.dmPage.settle(quiet!, limit!), [QUIET_MS, deadline - Date.now()])
            .then(() => true, () => false), // The page navigated away; look again.
          new Promise<false>((resolve) => setTimeout(resolve, deadline - Date.now(), false)),
        ])
        if (settled && !this.navigations.has(page)) return
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }

  async capture(page: Page, since: number): Promise<Capture> {
    const deadline = since + SETTLE_LIMIT_MS
    await this.settle(page, deadline)
    for (;;) {
      const read = await this.read(page)
      const version = await page.evaluate(() => window.dmPage.getVersion()).catch(() => -1)
      // Read again if the page changed between the DOM and the screenshot.
      if (version === read.snapshot.version || Date.now() >= deadline) return this.freeze(read)
      await this.settle(page, deadline)
    }
  }

  private async read(page: Page) {
    const snapshot = await page.evaluate((mask) => window.dmPage.read(mask), this.maskInputs)
    Object.assign(this.typed, snapshot.typed)
    const values = this.repeatedValues()
    await page.evaluate(([mask, list]) => window.dmPage.beginScreenshot(mask, list), [this.maskInputs, values] as const)
    try {
      // Playwright hides the caret by changing the field's style, which would count as a change of the page.
      const options = { animations: 'disabled', caret: 'initial', timeout: SCREENSHOT_TIMEOUT_MS } as const
      const screenshot = await page.screenshot(options)
      const pictures = new Map<number, { image: Buffer; style: string }>()
      const { width, height } = snapshot.viewport
      for (const { id, box } of snapshot.pictures) {
        const x = Math.max(0, box.x)
        const y = Math.max(0, box.y)
        const clip = { x, y, width: Math.min(width, box.x + box.width) - x, height: Math.min(height, box.y + box.height) - y }
        if (clip.width < 1 || clip.height < 1) continue
        const image = await page.screenshot({ ...options, clip })
        pictures.set(id, { image, style: `${x - box.x}px ${y - box.y}px/${clip.width}px ${clip.height}px no-repeat border-box border-box` })
      }
      // Read the page's files now, while the browser still has them.
      return { snapshot, screenshot, pictures, files: await this.loader.forPage(page) }
    } finally {
      await page.evaluate(() => window.dmPage.endScreenshot()).catch(() => {})
    }
  }

  private async freeze({ snapshot, screenshot, pictures, files }: Awaited<ReturnType<Capturer['read']>>): Promise<Capture> {
    const styles = new Map<number, string>()
    const freezer = new Freezer({ load: files.load, redact: this.redact, pictures: styles, doc: snapshot.doc, lateFonts: snapshot.lateFonts })
    for (const [id, { image, style }] of pictures)
      styles.set(id, `background:url("${freezer.keep(makeAsset(image, 'image/png'))}") ${style}`)
    const currentCss = (sheet: PageSnapshot['sheets'][number]) =>
      this.rebuilder.evaluate((s) => dmRebuild.currentCss(s), sheet)
    try {
      const shadowCss = new Map<number, string>()
      const [css] = await Promise.all([
        freezer.stylesheet(snapshot.sheets, currentCss),
        ...Object.entries(snapshot.shadowSheets).map(async ([id, sheets]) => {
          shadowCss.set(Number(id), await freezer.stylesheet(sheets, currentCss))
        }),
      ])
      await freezer.tree(snapshot.tree, snapshot.url, shadowCss)
      const html = await this.rebuilder.evaluate((tree) => dmRebuild.toHtml(tree), snapshot.tree)
      const head =
        '<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="script-src \'none\'"><link rel="stylesheet" href="styles.css">'
      return {
        screenshot,
        html: (snapshot.quirks ? '' : '<!DOCTYPE html>\n') + html.replace(/<head[^>]*>/, (tag) => tag + head),
        css,
        assets: [...freezer.assets.values()],
        missing: [...freezer.missing].map(this.redact),
        url: this.redact(snapshot.url),
        title: this.redact(snapshot.title),
        viewport: snapshot.viewport,
      }
    } finally {
      await files.close().catch(() => {})
    }
  }

  private repeatedValues() {
    if (!this.maskInputs) return []
    const values = Object.values(this.typed).map((value) => value.trim())
    return [...new Set(values)].filter((value) => value.length >= MIN_REPEATED_LENGTH)
  }

  /** Replaces typed values that the page repeats outside their field, also in URLs. */
  redact: Redact = (text) => {
    for (const value of this.repeatedValues()) {
      const encoded = encodeURIComponent(value)
      for (const form of new Set([value, encoded, encoded.replaceAll('%20', '+')]))
        text = text.replace(new RegExp(RegExp.escape(form), 'gi'), (found) => '*'.repeat(found.length))
    }
    return text
  }
}

/** Writes a step, or nothing at all if any part of it fails. */
export async function writeStep(flowDir: string, step: string, capture: Capture, details: object) {
  const dir = join(flowDir, 'steps', step)
  const { screenshot, html, css, assets, missing, url, title, viewport } = capture
  try {
    await mkdir(dir, { recursive: true })
    await mkdir(join(flowDir, 'assets'), { recursive: true })
    await Promise.all([
      writeFile(join(dir, 'screenshot.png'), screenshot),
      writeFile(join(dir, 'dom.html'), html),
      writeFile(join(dir, 'styles.css'), css),
      writeFile(join(dir, 'step.json'), `${JSON.stringify({ step, url, title, viewport, ...details, missingAssets: missing }, null, 2)}\n`),
      ...assets.map(({ file, body }) => writeFile(join(flowDir, 'assets', file), body)),
    ])
  } catch (error) {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

/** What the user did, as the bar names it. */
export function stepLabel({ kind, element }: Interaction) {
  if (!element) return kind
  const what = `${element.type} "${element.name}"`
  return kind === 'snap' ? `snap over ${what}` : kind === 'hover' ? `hover on ${what}` : what
}
