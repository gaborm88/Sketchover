import { cp, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { PNG } from 'pngjs'
import { DEV_URL, difference, fidelity, type Look, lookAt, measure, percent, PIXEL_LIMIT, readStep, test } from './helpers.ts'
import type { Browser, Page } from '@playwright/test'

/** The copy and the screenshot must show the hover state. */
async function expectHoverFidelity(viewer: Browser, live: Look, stepDir: string) {
  const result = await fidelity(viewer, live, stepDir)
  expect(result.pass, `copy differs by ${percent(result.pixels)}`).toBe(true)
  const screenshot = PNG.sync.read(await readFile(join(stepDir, 'screenshot.png')))
  expect(difference(live.image, screenshot), 'saved screenshot').toBeLessThanOrEqual(PIXEL_LIMIT)
  return `copy ${percent(result.pixels)}`
}

/** The copy must fail comparison without the rules that draw the hover state. */
async function expectFailsWithoutHoverRules(viewer: Browser, live: Look, stepDir: string) {
  const damaged = join(stepDir, '..', 'no-hover-rules')
  await cp(stepDir, damaged, { recursive: true })
  const css = await readFile(join(stepDir, 'styles.css'), 'utf8')
  const stripped = css.replace(/\n[^\n{}]*\[data-dm-hover\][^{}]*\{[^{}]*\}/g, '')
  expect(stripped).not.toContain('[data-dm-hover]')
  await writeFile(join(damaged, 'styles.css'), stripped)
  const without = await fidelity(viewer, live, damaged)
  expect(without.pass, 'without the [data-dm-hover] rules').toBe(false)
  return `without hover rules ${percent(without.pixels)}`
}

test('C30 Alt+Shift+S snaps the element under the pointer, with focus in a text field', async ({ open, viewer }) => {
  const recorder = await open(`${DEV_URL}/`)
  const { page, button } = recorder
  await expect(button('Snap (Alt+Shift+S)')).toHaveAttribute('title', /Alt\+Shift\+S/)
  await recorder.record()
  const field = page.getByLabel('Coupon code')
  await field.click()
  await recorder.confirmed('text field "Coupon code"')
  // What the app's own key handlers would see.
  await page.evaluate(() => {
    const seen: string[] = ((window as any).seen = [])
    for (const type of ['keydown', 'keypress', 'keyup', 'beforeinput', 'input']) {
      const note = (event: Event) => seen.push(`${type} ${(event as KeyboardEvent).code ?? ''}`)
      addEventListener(type, note, true)
      document.querySelector('input')!.addEventListener(type, note)
    }
  })
  const apply = page.getByRole('button', { name: 'Apply' })
  const box = (await apply.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.keyboard.press('Alt+Shift+KeyS')
  const stepDir = await recorder.confirmed('snap over button "Apply"')

  expect((await readStep(stepDir)).interaction).toMatchObject({ kind: 'snap', element: { type: 'button', name: 'Apply' } })
  await expect(field).toBeFocused()
  await expect(field).toHaveValue('')
  const seen: string[] = await page.evaluate(() => (window as any).seen)
  expect(seen.filter((event) => !/ (AltLeft|ShiftLeft)$/.test(event))).toEqual([])
  expect(await apply.evaluate((el) => el.matches(':hover'))).toBe(true)
  // The hover colour, in the screenshot and in the copy.
  expect(await apply.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(242, 182, 48)')
  const live = await lookAt(page)

  // The Snap button still works.
  await button('Snap (Alt+Shift+S)').click()
  await recorder.confirmed('snap')

  const result = `${await expectHoverFidelity(viewer, live, stepDir)}, ${await expectFailsWithoutHoverRules(viewer, live, stepDir)}`
  const html = await readFile(join(stepDir, 'dom.html'), 'utf8')
  expect(html.match(/<button [^>]*>/g)!.filter((tag) => tag.includes('class="apply"') && tag.includes('data-dm-hover'))).toHaveLength(1)
  measure(`1 snap step, app saw ${seen.length} modifier key events and no S; ${result}`)
})

/** Rests the pointer on the middle of an element. */
async function restOn(page: Page, selector: string, ms: number) {
  const box = (await page.locator(selector).first().boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 3 })
  await page.waitForTimeout(ms)
}
const AWAY = { x: 1400, y: 300 }

test('C31 resting on a tooltip gives one hover step, and nothing else does', async ({ open, viewer }) => {
  const recorder = await open(`${DEV_URL}/`)
  const { page, button, project } = recorder
  const stepCount = async () => (await readdir(join(await recorder.recordingDir(), 'steps'))).length

  await button('Record').click()
  await restOn(page, '.info', 1500)
  await page.mouse.move(AWAY.x, AWAY.y)
  await page.waitForTimeout(1500)
  expect(await readdir(project)).toEqual(['.gitignore'])
  await button('Accept and record').click()
  await recorder.confirmed('start')

  // Passing over the tooltip's button, and resting on a button that only changes colour.
  const field = (await page.getByLabel('Coupon code').boundingBox())!
  const info = (await page.locator('.info').boundingBox())!
  await page.mouse.move(info.x - 200, info.y + info.height / 2)
  await page.mouse.move(info.x + 300, info.y + info.height / 2, { steps: 10 })
  await page.mouse.move(field.x + 10, field.y + 10, { steps: 10 })
  await restOn(page, '.apply', 1500)
  await page.mouse.move(AWAY.x, AWAY.y)
  await page.waitForTimeout(1500)
  expect(await stepCount()).toBe(1)

  await restOn(page, '.info', 3000)
  await expect(page.getByRole('tooltip')).toBeVisible()
  const live = await lookAt(page)
  await page.mouse.move(AWAY.x, AWAY.y)
  const stepDir = await recorder.confirmed('hover on button "About gift wrapping"')
  expect((await readStep(stepDir)).interaction).toMatchObject({ kind: 'hover', element: { type: 'button', name: 'About gift wrapping' } })
  const html = await readFile(join(stepDir, 'dom.html'), 'utf8')
  expect(html).toMatch(/role="tooltip"[^>]*>Wrapped in recycled paper, with a card\./)
  expect(html.match(/<button [^>]*>/g)!.filter((tag) => tag.includes('class="info"') && tag.includes('data-dm-hover'))).toHaveLength(1)
  const fidelity = await expectHoverFidelity(viewer, live, stepDir)

  // A typed value stays masked in a hover step.
  await page.getByLabel('Coupon code').click()
  await recorder.confirmed('text field "Coupon code"')
  await page.keyboard.type('QX-7731')
  await restOn(page, '.info', 3000)
  await page.mouse.move(AWAY.x, AWAY.y)
  const masked = await recorder.confirmed('hover on button "About gift wrapping"')
  const files = (await readdir(masked)).filter((file) => /\.(html|css|json)$/.test(file))
  for (const file of files) expect(await readFile(join(masked, file), 'utf8'), file).not.toContain('QX-7731')

  // A part of the page that changes by itself, rested on and rested beside.
  await page.evaluate(() => {
    const carousel = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'carousel' }))
    Object.assign(carousel.style, { position: 'fixed', left: '20px', top: '20px', width: '200px', height: '80px' })
    let slide = 0
    const turn = () => carousel.replaceChildren(Object.assign(document.createElement('p'), { textContent: `Slide ${++slide}`, style: 'margin:0;height:80px;background:#dde' }))
    turn()
    setInterval(turn, 700)
  })
  await restOn(page, '#carousel', 3000)
  await restOn(page, 'h1', 3000)
  await page.mouse.move(AWAY.x, AWAY.y)
  await page.waitForTimeout(1500)
  expect(await stepCount()).toBe(recorder.steps)
  measure(`1 hover step, ${fidelity}; none from passing, colour only, before the warning or a self-changing part; typed value masked`)
})

test('C31 no hover step on the page that polls forever', async ({ open }) => {
  const recorder = await open(`${DEV_URL}/review.html`)
  const { page } = recorder
  await recorder.record()
  await restOn(page, 'main', 3000)
  await restOn(page, 'button', 3000)
  await page.mouse.move(AWAY.x, AWAY.y)
  await page.waitForTimeout(1500)
  expect(await readdir(join(await recorder.recordingDir(), 'steps'))).toHaveLength(1)
  expect(Number(await page.locator('main').getAttribute('data-polls'))).toBeGreaterThan(50)
  measure('no hover step while polling')
})
