import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { expectFidelity, lookAt, measure, percent, readStep, test } from './helpers.ts'

test.use({ headless: false })

test('C9 live google.com flow', async ({ open, viewer }) => {
  const recorder = await open('https://www.google.com/?hl=en', { maskInputs: false })
  const { page } = recorder
  const stopIfBlocked = async () => {
    const blocked = /\/sorry\//.test(page.url()) || (await page.locator('iframe[src*="recaptcha"], #captcha-form').count()) > 0
    if (blocked) test.info().annotations.push({ type: 'blocked' })
    expect(blocked, 'Google shows a block page').toBe(false)
  }
  const differences: number[] = []
  const check = async (name: string, stepDir: string) =>
    differences.push(await expectFidelity(viewer, await lookAt(page), stepDir, name))

  await stopIfBlocked()
  await recorder.record()
  await check('1-start', await recorder.stepDir(1))

  await page.getByRole('button', { name: 'Reject all' }).click()
  const rejected = await recorder.confirmed('button "Reject all"')
  await stopIfBlocked()
  await check('2-rejected', rejected)

  await page.getByRole('combobox', { name: 'Search' }).click()
  const search = await recorder.confirmed('text field "Search"')
  await check('3-search', search)

  await page.keyboard.type('design systems', { delay: 60 })
  await expect(page.getByRole('option').first()).toBeVisible()
  await recorder.button('Snap (Alt+Shift+S)').click()
  const snap = await recorder.confirmed('snap')
  await stopIfBlocked()
  await expect(page.getByRole('option').first()).toBeVisible()
  await check('4-suggestions', snap)
  expect((await readStep(snap)).url).toContain('google.com')

  const flow = await recorder.save('google')
  const { steps } = JSON.parse(await readFile(join(flow, 'flow.json'), 'utf8'))
  expect(steps.map((step: { interaction: { kind: string; element: { name: string } | null } }) => [step.interaction.kind, step.interaction.element?.name])).toEqual([
    ['start', undefined],
    ['click', 'Reject all'],
    ['click', 'Search'],
    ['snap', undefined],
  ])
  measure(`4 steps, pixels ${differences.map(percent).join(' ')}`)
})
