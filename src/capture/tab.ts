// What recording needs from a browser: Playwright's own, or the user's Chrome through the extension.
import type { Frame, Page, Request } from 'playwright'
import type { Asset, AssetLoader } from './assets.ts'
import type { Rect } from './types.ts'

const SCREENSHOT_TIMEOUT_MS = 5000

type DmPage = Window['dmPage']
export type Files = { load(url: string): Promise<Asset | null>; close(): Promise<unknown> }

export interface Tab {
  /** Calls a function of the recording script in the page. */
  call<K extends keyof DmPage>(name: K, ...args: Parameters<DmPage[K]>): Promise<Awaited<ReturnType<DmPage[K]>>>
  /** The page as PNG, then each area of it. */
  screenshots(viewport: { width: number; height: number }, areas: Rect[]): Promise<Buffer[]>
  files(): Promise<Files>
  /** Whether the page is about to be replaced by another one. */
  readonly navigating: boolean
  /** The tab that the last click opened, when this one can no longer be captured. */
  readonly successor?: Tab | null
  /** Calls back once the page goes away. Returns how to stop waiting. */
  onLeave(left: () => void): () => void
}

/** The tabs being recorded. */
export interface Tabs {
  all(): Tab[]
  /** Opens a page that is not recorded. */
  open(url: string): Promise<{ closed: Promise<unknown>; close(): Promise<unknown> }>
}

export class PlaywrightTab implements Tab {
  private navigation: Request | null = null
  private page: Page
  private loader: AssetLoader

  constructor(page: Page, loader: AssetLoader) {
    this.page = page
    this.loader = loader
    const ended = (request: Request) => {
      if (this.navigation === request) this.navigation = null
    }
    page.on('request', (request) => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) this.navigation = request
    })
    page.on('requestfinished', ended)
    page.on('requestfailed', ended)
  }

  get navigating() {
    return this.navigation !== null
  }

  call<K extends keyof DmPage>(name: K, ...args: Parameters<DmPage[K]>) {
    return this.page.evaluate(([name, args]) => (window.dmPage[name] as (...args: unknown[]) => any)(...args), [name, args] as const)
  }

  async screenshots(_viewport: unknown, areas: Rect[]) {
    // Playwright hides the caret by changing the field's style, which would count as a change of the page.
    const options = { animations: 'disabled', caret: 'initial', timeout: SCREENSHOT_TIMEOUT_MS } as const
    const images = [await this.page.screenshot(options)]
    for (const clip of areas) images.push(await this.page.screenshot({ ...options, clip }))
    return images
  }

  files() {
    return this.loader.forPage(this.page)
  }

  onLeave(left: () => void) {
    const navigated = (frame: Frame) => frame === this.page.mainFrame() && left()
    this.page.on('framenavigated', navigated).on('close', left)
    return () => void this.page.off('framenavigated', navigated).off('close', left)
  }
}
