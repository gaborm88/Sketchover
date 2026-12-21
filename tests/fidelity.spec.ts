import { cp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DEV_URL, expectFidelity, fidelity, lookAt, measure, percent, PIXEL_LIMIT, PROD_URL, type Recorder, test } from './helpers.ts'
import { expect } from '@playwright/test'

type Act = { label: string; act: (recorder: Recorder) => Promise<unknown> }
const PAGES: { style: string; path: string; acts: Act[] }[] = [
  {
    style: 'plain CSS',
    path: '/',
    acts: [
      { label: 'button "Options"', act: ({ page }) => page.getByRole('button', { name: 'Options' }).click() },
      {
        label: 'snap',
        act: async ({ page, button }) => {
          await page.locator('.notes').evaluate((notes) => (notes.scrollTop = 70))
          await button('Snap (Alt+Shift+S)').click()
        },
      },
    ],
  },
  {
    style: 'Tailwind',
    path: '/delivery.html',
    acts: [
      { label: 'radio "Express delivery"', act: ({ page }) => page.getByText('Express delivery').click() },
      { label: 'checkbox "Leave it at the door"', act: ({ page }) => page.getByRole('checkbox').click() },
    ],
  },
  {
    style: 'styled-components',
    path: '/details.html',
    acts: [
      { label: 'text field "Full name"', act: ({ page }) => page.getByLabel('Full name').click() },
      {
        label: 'text field "Full name"',
        act: async ({ page }) => {
          await page.keyboard.type('Aino Virtanen')
          await page.keyboard.press('Tab')
        },
      },
    ],
  },
  {
    style: 'emotion',
    path: '/review.html',
    acts: [{ label: 'button "Receipt"', act: ({ page }) => page.getByRole('button', { name: 'Receipt' }).click() }],
  },
]

for (const { style, path, acts } of PAGES) {
  for (const [build, url] of [['dev', DEV_URL], ['production', PROD_URL]] as const) {
    test(`C2 ${style}, ${build} build`, async ({ open, viewer }) => {
      const recorder = await open(url + path, { maskInputs: false })
      await recorder.record()
      let worst = await expectFidelity(viewer, await lookAt(recorder.page), await recorder.stepDir(1), 'start')
      for (const [i, { label, act }] of acts.entries()) {
        await act(recorder)
        const stepDir = await recorder.confirmed(label)
        worst = Math.max(worst, await expectFidelity(viewer, await lookAt(recorder.page), stepDir, `step-${i + 2}`))
      }
      measure(`${style} ${build} ${percent(worst)}`)
    })
  }
}

test('C2 a page scrolled down', async ({ open, viewer }) => {
  const recorder = await open(`${DEV_URL}/`)
  await recorder.page.addStyleTag({ content: 'main { min-height: 1600px }' })
  await recorder.page.mouse.wheel(0, 120)
  await expect.poll(() => recorder.page.evaluate(() => scrollY)).toBe(120)
  await recorder.record()
  const pixels = await expectFidelity(viewer, await lookAt(recorder.page), await recorder.stepDir(1), 'scrolled')
  measure(`scrolled ${percent(pixels)}`)
})

test('C2 a web font that arrived too late to be used', async ({ open, viewer }) => {
  const recorder = await open(`${DEV_URL}/`)
  const font = import.meta.resolve('@fontsource/inter/files/inter-latin-700-normal.woff2').replace('file://', '/@fs')
  const late = `@font-face { font-family: Late; font-display: optional; src: url('${font}') } h1 { font-family: Late, serif }`
  await recorder.page.addStyleTag({ content: late })
  await recorder.page.waitForFunction(() => [...document.fonts].some((face) => face.family === 'Late' && face.status === 'loaded'))
  await recorder.record()
  const pixels = await expectFidelity(viewer, await lookAt(recorder.page), await recorder.stepDir(1), 'late-font')
  measure(`late font ${percent(pixels)}`)
})

test('C3 a damaged snapshot fails', async ({ open, viewer }) => {
  const recorder = await open(`${DEV_URL}/`)
  await recorder.record()
  await recorder.page.getByRole('button', { name: 'Options' }).click()
  const stepDir = await recorder.confirmed('button "Options"')
  const live = await lookAt(recorder.page)
  expect((await fidelity(viewer, live, stepDir)).pass).toBe(true)

  const damaged = join(stepDir, '..', 'damaged')
  const css = await readFile(join(stepDir, 'styles.css'), 'utf8')
  const sheets = css.split(/(?=\/\* stylesheet \d+ \*\/)/)
  for (const [name, marker] of [['cart.css', '.next:hover'], ['menu.css', "[role='menuitem']"]] as const) {
    const rest = sheets.filter((sheet) => !sheet.includes(marker.replace(':hover', '[data-dm-hover]')))
    expect(rest).toHaveLength(sheets.length - 1)
    await cp(stepDir, damaged, { recursive: true })
    await writeFile(join(damaged, 'styles.css'), rest.join(''))
    const result = await fidelity(viewer, live, damaged)
    expect(result.pass, `without ${name}`).toBe(false)
    expect(result.pixels, `without ${name}`).toBeGreaterThan(PIXEL_LIMIT)
    measure(`without ${name} ${percent(result.pixels)}`)
  }

  const html = await readFile(join(stepDir, 'dom.html'), 'utf8')
  const noscript = await recorder.page.evaluate(() => document.querySelector('noscript')!.outerHTML)
  await cp(stepDir, damaged, { recursive: true })
  await writeFile(join(damaged, 'dom.html'), html.replace(/<body[^>]*>/, (tag) => tag + noscript))
  const result = await fidelity(viewer, live, damaged)
  expect(result.pass, 'with <noscript>').toBe(false)
  expect(result.sameText, 'with <noscript>').toBe(false)
  measure(`with <noscript> ${percent(result.pixels)}, text ${result.sameText ? 'same' : 'differs'}`)
})
