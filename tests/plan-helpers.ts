import { type ChildProcess, spawn } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, type Page, type Request } from '@playwright/test'
import pixelmatch from 'pixelmatch'
import { PNG } from 'pngjs'
import type { Operation } from '../src/plan/types.ts'
import { DEV_URL, type Look, openRecorder, test as base } from './helpers.ts'

const MAIN = join(import.meta.dirname, '../src/cli/main.ts')
/** Large enough to show a step at its recorded size. */
export const FULL_SIZE = { width: 1840, height: 1200 }
export const STEPS = ['01', '02', '03', '04', '05', '06', '07', '08', '09']

/** Records a flow through all pages of the example app, with typed values masked. The cart is loaded twice. */
export async function recordCheckout() {
  const recorder = await openRecorder(`${DEV_URL}/`, { headless: true })
  const { page, button } = recorder
  await recorder.record()
  await page.getByRole('button', { name: 'Options' }).click()
  await recorder.confirmed('button "Options"')
  await page.locator('.notes').evaluate((notes) => (notes.scrollTop = 70))
  await button('Snap').click()
  await recorder.confirmed('snap')
  await page.getByRole('link', { name: 'Choose delivery' }).click()
  await recorder.confirmed('link "Choose delivery"')
  // The text of the cart's link once more, at another place.
  await page.locator('main').evaluate((main) => main.insertAdjacentHTML('beforeend', '<p><a>Choose delivery</a></p>'))
  await page.getByText('Express delivery').click()
  await recorder.confirmed('radio "Express delivery"')
  await page.getByRole('link', { name: 'Enter your details' }).click()
  await recorder.confirmed('link "Enter your details"')
  await page.getByLabel('Full name').focus()
  await page.keyboard.type('Aino Virtanen')
  await page.keyboard.press('Tab')
  await recorder.confirmed('text field "Full name"')
  await page.getByRole('button', { name: 'Review order' }).click()
  await recorder.confirmed('button "Review order"')
  await page.goto(`${DEV_URL}/`)
  await expect(page.getByRole('heading')).toHaveText('Your cart')
  await button('Snap').click()
  await recorder.confirmed('snap')
  await recorder.save('checkout')
  const closed = recorder.session.closed()
  await recorder.session.context.close()
  await closed
  return { project: recorder.project, remove: () => rm(recorder.dir, { recursive: true, force: true }) }
}

export type OpenPlan = Awaited<ReturnType<typeof openPlan>>

export const test = base.extend<{ plan: OpenPlan }, { recorded: string }>({
  recorded: [
    async ({}, use) => {
      const { project, remove } = await recordCheckout()
      await use(project)
      await remove()
    },
    { scope: 'worker' },
  ],
  plan: async ({ recorded, viewer }, use) => {
    const dir = await mkdtemp(join(tmpdir(), 'dm-plan-'))
    await cp(recorded, dir, { recursive: true })
    const context = await viewer.newContext({ viewport: FULL_SIZE })
    const plan = await openPlan(dir, await context.newPage())
    await use(plan)
    await plan.stop()
    await context.close()
    await rm(dir, { recursive: true, force: true })
    // Playwright also reports requests that the page's policy stopped before they were sent.
    const sent = plan.foreign.filter((request) => request.failure()?.errorText !== 'csp').map((request) => request.url())
    expect(sent, 'requests outside the session').toEqual([])
  },
})

/** Runs a `dm` command as a process of its own. */
export function run(cwd: string, args: string[]) {
  const child = spawn(process.execPath, [MAIN, ...args], { cwd, env: { ...process.env, DM_HEADLESS: '1' } })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (data) => (stdout += data))
  child.stderr.on('data', (data) => (stderr += data))
  const done = once(child, 'close').then(([code]) => ({ code: code as number | null, stdout, stderr }))
  return { child, done, output: () => stdout }
}

export async function openPlan(project: string, page: Page) {
  const foreign: Request[] = []
  let opened: ChildProcess | null = null
  page.on('request', (request) => {
    if (!request.url().startsWith(plan.base) && !request.url().startsWith('data:')) foreign.push(request)
  })
  const plan = {
    project, page, foreign,
    base: '',
    flowDir: join(project, '.designmode/flows/checkout'),
    planDir: join(project, '.designmode/plans/redesign'),
    async start(name = 'redesign') {
      const { child, done, output } = run(project, ['plan', 'checkout', '--name', name])
      opened = child
      await Promise.race([
        expect.poll(output, { timeout: 30_000 }).toContain('is open'),
        done.then(({ stderr }) => Promise.reject(new Error(`dm plan ended: ${stderr}`))),
      ])
      const { port, token } = JSON.parse(await readFile(join(project, '.designmode/session.json'), 'utf8'))
      plan.base = `http://127.0.0.1:${port}/${token}/`
      await page.goto(plan.base)
      await expect(page.locator('.strip button')).toHaveCount(STEPS.length)
    },
    /** Ends `dm plan` the way a crash does. */
    async stop() {
      if (!opened || opened.exitCode !== null || opened.signalCode) return
      opened.kill('SIGKILL')
      await once(opened, 'close')
    },
    dm: (...args: string[]) => run(project, args).done,
    async reply(text: string, operations: Operation[]) {
      const file = join(project, 'ops.json')
      await writeFile(file, JSON.stringify(operations))
      return run(project, ['reply', text, '--ops', file]).done
    },
    /** Applies operations that must succeed. */
    async apply(...operations: Operation[]) {
      const { code, stdout, stderr } = await plan.reply('Done', operations)
      expect(stderr).toBe('')
      expect(code).toBe(0)
      return JSON.parse(stdout) as { changes: { change: string; steps: string[]; added?: string }[]; screenshots: { step: string; path: string }[] }
    },
    async show(step: string, view: 'original' | 'plan') {
      await page.locator('.strip button', { hasText: `${step} ` }).click()
      await page.locator(`.views button[value=${view}]`).click()
      const frame = page.locator(`iframe[title=${view === 'plan' ? 'Plan' : 'Original'}]`)
      await expect
        .poll(() => frame.evaluate((el: HTMLIFrameElement) => `${el.contentDocument!.readyState} ${el.contentWindow!.location.pathname} ${getComputedStyle(el).visibility}`))
        .toMatch(new RegExp(`^complete .*/${view}/steps/${step}/dom.html visible$`))
      await page.mouse.move(0, 0)
      return frame
    },
    /** The step in the frame as the user sees it. */
    async look(step: string, view: 'original' | 'plan'): Promise<Look & { box: { x: number; y: number; width: number; height: number } }> {
      const frame = await plan.show(step, view)
      const text = await frame.evaluate((el: HTMLIFrameElement) => el.contentDocument!.body.innerText)
      const box = (await page.locator('.step').boundingBox())!
      const image = PNG.sync.read(await page.screenshot({ animations: 'disabled', clip: box }))
      return { image, text, box }
    },
    /** ID of an element as it was recorded. */
    async idOf(step: string, selector: string) {
      const other = await page.context().newPage()
      await other.goto(`${plan.base}original/steps/${step}/dom.html`)
      const id = await other.locator(selector).first().getAttribute('data-dm-id')
      await other.close()
      return id!
    },
    /** Opens the changed step by itself, at its recorded size. */
    async open(step: string, view: 'original' | 'plan' = 'plan') {
      const other = await page.context().newPage()
      await other.setViewportSize({ width: 1440, height: 900 })
      await other.goto(`${plan.base}${view}/steps/${step}/dom.html`)
      await other.evaluate(async () => {
        document.body.getBoundingClientRect()
        await document.fonts.ready
      })
      return other
    },
  }
  await plan.start()
  return plan
}

/** Share of different pixels between two pictures of any one size. */
export function compare(a: PNG, b: PNG) {
  expect([a.width, a.height]).toEqual([b.width, b.height])
  return pixelmatch(a.data, b.data, undefined, a.width, a.height, { threshold: 0.1 }) / (a.width * a.height)
}

/** A picture of one element alone on white, at a place that does not depend on its page. */
export async function pictureOf(page: Page, id: string, at: { x: number; y: number } | null) {
  const el = page.locator(`[data-dm-id="${id}"]`)
  const text = await el.innerText()
  await el.evaluate((el, at) => {
    const own = `[data-dm-id="${el.getAttribute('data-dm-id')}"]`
    const sheet = document.createElement('style')
    // Moves by whole and part pixels, because text is drawn differently in between.
    const { x, y } = el.getBoundingClientRect()
    const move = at ? `position:relative!important;left:${at.x - x}px!important;top:${at.y - y}px!important` : ''
    sheet.textContent = `html{background:#fff!important}
      :has(${own}):not(html){background:none!important;border-color:transparent!important;box-shadow:none!important;overflow:visible!important}
      body *:not(${own}, ${own} *, :has(${own})){visibility:hidden!important}
      ${own}${own}${own}{${move}}`
    document.head.append(sheet)
  }, at)
  const box = (await el.boundingBox())!
  const { height, minHeight } = await el.evaluate((el) => {
    const { height, minHeight } = getComputedStyle(el)
    return { height, minHeight }
  })
  const clip = { x: Math.floor(box.x) - 2, y: Math.floor(box.y) - 2, width: Math.ceil(box.width) + 5, height: Math.ceil(box.height) + 5 }
  const image = PNG.sync.read(await page.screenshot({ animations: 'disabled', clip }))
  await page.close()
  return { image, text, box, height, minHeight }
}
