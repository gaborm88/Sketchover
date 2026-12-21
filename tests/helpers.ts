import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { type Browser, chromium, expect, type Page, test as base } from '@playwright/test'
import pixelmatch from 'pixelmatch'
import { PNG } from 'pngjs'
import { type Options, Session } from '../src/cli/session.ts'

export const DEV_URL = 'http://localhost:5183'
export const PROD_URL = 'http://localhost:5184'
export const PIXEL_LIMIT = 0.002

export type Recorder = Awaited<ReturnType<typeof openRecorder>>
type Fixtures = {
  open: (url: string, options?: Partial<Options> & { config?: string }) => Promise<Recorder>
  viewer: Browser
}

export const test = base.extend<Fixtures>({
  open: async ({ headless }, use) => {
    const opened: Recorder[] = []
    await use(async (url, options) => {
      const recorder = await openRecorder(url, { headless, ...options })
      opened.push(recorder)
      return recorder
    })
    for (const { session, dir } of opened) {
      const closed = session.closed()
      await session.context.close()
      await closed
      await rm(dir, { recursive: true, force: true })
    }
  },
  // The same kind of browser as the recorded one, because visible and headless Chromium draw text differently.
  viewer: async ({ headless }, use) => {
    const browser = await chromium.launch({ headless })
    await use(browser)
    await browser.close()
  },
})

/** Prints in the `npm run verify` line of the test's check. */
export function measure(text: string) {
  test.info().annotations.push({ type: 'measure', description: text })
}

/** `config` is the text of the project's sketchover.config.ts. `session` is the class that records, by default the one in src. */
export async function openRecorder(url: string, { config, ...options }: Partial<Options> & { config?: string } = {}, session: typeof Session = Session) {
  const dir = await mkdtemp(join(tmpdir(), 'dm-test-'))
  const project = join(dir, 'project')
  await mkdir(project)
  // As in this repository: else Playwright's loader turns the config into CommonJS.
  if (config) await writeFile(join(project, 'package.json'), '{ "type": "module" }\n')
  if (config) await writeFile(join(project, 'sketchover.config.ts'), config)
  const opened = await session.open({ url, cwd: project, profileDir: join(dir, 'profile'), ...options })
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
  }
  return recorder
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
