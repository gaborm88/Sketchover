import { once } from 'node:events'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { type AddressInfo, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { type Browser, chromium, expect, type Page, test as base } from '@playwright/test'
import pixelmatch from 'pixelmatch'
import { PNG } from 'pngjs'
import { type Options, Session } from '../src/cli/session.ts'
import { PORT } from '../src/extension/protocol.ts'
import { listen } from '../src/extension/receiver.ts'

export const DEV_URL = 'http://localhost:5183'
export const PROD_URL = 'http://localhost:5184'
const EXTENSION = join(import.meta.dirname, '../dist/chrome-extension')
export const PIXEL_LIMIT = 0.002

export type Recorder = Awaited<ReturnType<typeof openRecorder>>
type OpenOptions = Partial<Options> & { config?: string; extension?: boolean }
type Fixtures = {
  open: (url: string, options?: OpenOptions) => Promise<Recorder>
  viewer: Browser
  /** Records through the browser extension and "sketchover listen" instead of the recorder's own browser. */
  extension: boolean
}

export const test = base.extend<Fixtures>({
  extension: [false, { option: true }],
  open: async ({ headless, extension }, use) => {
    const opened: Recorder[] = []
    await use(async (url, options) => {
      const recorder = await openRecorder(url, { headless, extension, ...options })
      opened.push(recorder)
      return recorder
    })
    for (const { close, dir } of opened) {
      await close()
      await rm(dir, { recursive: true, force: true })
    }
  },
  // The same kind of browser as the recorded one, because visible and headless Chromium draw text differently.
  viewer: async ({ headless, extension }, use) => {
    const browser = await chromium.launch({ headless, ...(extension ? { channel: 'chromium' } : {}) })
    await use(browser)
    await browser.close()
  },
})

/** Prints in the `npm run verify` line of the test's check. */
export function measure(text: string) {
  test.info().annotations.push({ type: 'measure', description: text })
}

/** `config` is the text of the project's sketchover.config.ts. `session` is the class that records, by default the one in src. */
export async function openRecorder(url: string, { config, extension, ...options }: OpenOptions = {}, session: typeof Session = Session) {
  const dir = await mkdtemp(join(tmpdir(), 'dm-test-'))
  const project = join(dir, 'project')
  await mkdir(project)
  // As in this repository: else Playwright's loader turns the config into CommonJS.
  if (config) await writeFile(join(project, 'package.json'), '{ "type": "module" }\n')
  if (config) await writeFile(join(project, 'sketchover.config.ts'), config)
  const start = extension ? openExtension : (all: Options) => session.open(all)
  const opened = await start({ url, cwd: project, profileDir: join(dir, 'profile'), ...options })
  const page = opened.context.pages()[0]!
  const bar = page.locator('design-mode-bar')
  const button = (name: string) => bar.getByRole('button', { name, exact: true })
  const status = bar.getByRole('status')
  let steps = 0
  const recorder = {
    session: opened, page, bar, button, status, dir, project,
    get steps() {
      return steps
    },
    /** The folder being recorded into, before Stop gives it its name. */
    async recordingDir() {
      const [name] = (await readdir(join(project, '.sketchover'))).filter((entry) => entry.startsWith('recording-'))
      return join(project, '.sketchover', name!)
    },
    async stepDir(step: number) {
      return join(await recorder.recordingDir(), 'steps', String(step).padStart(2, '0'))
    },
    async record() {
      await button('Record').click()
      await button('Accept and record').click()
      await recorder.confirmed('start')
    },
    /** Waits for the bar to confirm the next step, and checks that nothing else was recorded. */
    async confirmed(label: string) {
      steps++
      await expect(status).toHaveText(`Recorded: ${label} · step ${steps}`)
      expect(await readdir(join(await recorder.recordingDir(), 'steps'))).toHaveLength(steps)
      return recorder.stepDir(steps)
    },
    async save(name: string) {
      await button('Stop').click()
      await bar.getByLabel('Flow name').fill(name)
      await button('Save flow').click()
      await expect(status).toHaveText(/^Saved flow/)
      return join(project, '.sketchover', 'flows', name)
    },
    async close() {
      const closed = opened.closed()
      await opened.context.close()
      await closed
    },
  }
  return recorder
}

/** A browser with the built extension, whose button was pressed on the page. */
export async function openExtension({ url, cwd, maskInputs, headless = false, profileDir }: Options) {
  const port = await freePort()
  const folder = `${profileDir}-extension`
  await cp(EXTENSION, folder, { recursive: true })
  const worker = join(folder, 'worker.js')
  await writeFile(worker, (await readFile(worker, 'utf8')).replaceAll(String(PORT), String(port)))
  const receiver = await listen({ cwd, port, ...(maskInputs === undefined ? {} : { maskInputs }) })
  const context = await chromium.launchPersistentContext(profileDir!, {
    channel: 'chromium', headless, viewport: { width: 1440, height: 900 }, args: [`--disable-extensions-except=${folder}`, `--load-extension=${folder}`],
  })
  const extension = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
  const page = context.pages()[0]!
  await page.goto(url)
  /** What pressing the extension's button does. */
  const press = () =>
    extension.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
      ;(chrome.action.onClicked as unknown as { dispatch(tab: chrome.tabs.Tab): void }).dispatch(tab!)
    })
  await press()
  await expect(page.locator('design-mode-bar').getByRole('button', { name: 'Record', exact: true })).toBeVisible()
  // As the bar asks, on a page whose styles were added while the extension was not there.
  if (await page.getByText('Reload the page before you record').isVisible()) await page.reload()
  const closed = async () => {
    await new Promise((resolve) => context.once('close', resolve))
    await receiver.close()
  }
  return { context, closed, press, port, receiver, extension }
}

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  server.close()
  return port
}

export type Look = { image: PNG; text: string }

/** The live page as the user sees it, without the bar. Does not use the tool's own capture. */
export async function lookAt(page: Page): Promise<Look> {
  const display = (value: string) =>
    page.evaluate((v) => document.querySelector<HTMLElement>('design-mode-bar')?.style.setProperty('display', v, 'important'), value)
  await display('none')
  const image = PNG.sync.read(await page.screenshot({ animations: 'disabled' }))
  const text = await page.evaluate(() => document.body.innerText)
  await display('block')
  return { image, text }
}

export type Fidelity = { pass: boolean; pixels: number; sameText: boolean; requests: string[]; frozen: Look }

/** Opens a saved step from disk, with scripts and network off, and compares it with the live page. */
export async function fidelity(viewer: Browser, live: Look, stepDir: string): Promise<Fidelity> {
  const context = await viewer.newContext({ viewport: { width: 1440, height: 900 }, javaScriptEnabled: false, offline: true })
  const page = await context.newPage()
  const requests: string[] = []
  page.on('request', (request) => {
    if (!/^(file|data):/.test(request.url())) requests.push(request.url())
  })
  await page.goto(pathToFileURL(join(stepDir, 'dom.html')).href)
  const image = PNG.sync.read(await page.screenshot({ animations: 'disabled' }))
  const text = await page.evaluate(() => document.body.innerText)
  await context.close()
  const pixels = difference(live.image, image)
  const sameText = text === live.text
  return { pass: pixels <= PIXEL_LIMIT && sameText && requests.length === 0, pixels, sameText, requests, frozen: { image, text } }
}

export function difference(a: PNG, b: PNG) {
  expect([a.width, a.height, b.width, b.height]).toEqual([1440, 900, 1440, 900])
  return pixelmatch(a.data, b.data, undefined, a.width, a.height, { threshold: 0.1 }) / (a.width * a.height)
}

export const percent = (ratio: number) => `${(ratio * 100).toFixed(3)}%`

/** Compares a saved step with the live page, and keeps the pictures if they differ. */
export async function expectFidelity(viewer: Browser, live: Look, stepDir: string, name: string) {
  const result = await fidelity(viewer, live, stepDir)
  if (!result.pass) {
    await writeFile(test.info().outputPath(`${name}-live.png`), PNG.sync.write(live.image))
    await writeFile(test.info().outputPath(`${name}-frozen.png`), PNG.sync.write(result.frozen.image))
  }
  const { pixels, requests, frozen } = result
  expect.soft(frozen.text, `${name}: visible text`).toBe(live.text)
  expect.soft(requests, `${name}: network requests`).toEqual([])
  expect.soft(pixels, `${name}: share of different pixels`).toBeLessThanOrEqual(PIXEL_LIMIT)
  const saved = PNG.sync.read(await readFile(join(stepDir, 'screenshot.png')))
  expect.soft(difference(live.image, saved), `${name}: saved screenshot`).toBeLessThanOrEqual(PIXEL_LIMIT)
  return pixels
}

export async function readStep(stepDir: string) {
  return JSON.parse(await readFile(join(stepDir, 'step.json'), 'utf8'))
}
