import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { PNG } from 'pngjs'
import { EXTENSION_ID } from '../src/extension/protocol.ts'
import { listen } from '../src/extension/receiver.ts'
import { DEV_URL, difference, measure, type openExtension, percent, readStep, test } from './helpers.ts'
import { recordCheckout, STEPS } from './plan-helpers.ts'

// Playwright's "extension" project runs the checks of the recorder through the extension. These are about the extension alone.
test.use({ extension: true })
type Opened = Awaited<ReturnType<typeof openExtension>>

test('C36 the checkout recorded both ways is the same flow', async () => {
  const [recorder, extension] = await Promise.all([recordCheckout(), recordCheckout(undefined, true)])
  const flowOf = ({ project }: typeof recorder) => join(project, '.sketchover/flows/checkout')
  const flow = async (from: typeof recorder) => {
    // Text is a fraction of a pixel wider in one browser, and every page load has its own IDs.
    const { recordedAt, ...rest } = JSON.parse(await readFile(join(flowOf(from), 'flow.json'), 'utf8'), (key, value) => (key === 'box' || key === 'elementId' ? undefined : value))
    return rest
  }
  expect(await flow(extension)).toEqual(await flow(recorder))
  let worst = 0
  for (const step of STEPS) {
    const [a, b] = [recorder, extension].map((from) => join(flowOf(from), 'steps', step)) as [string, string]
    expect(await readdir(b, { recursive: true }), step).toEqual(await readdir(a, { recursive: true }))
    // Text is also drawn differently, so this only finds something that is missing or moved.
    const [before, after] = await Promise.all([a, b].map(async (dir) => PNG.sync.read(await readFile(join(dir, 'screenshot.png')))))
    worst = Math.max(worst, difference(before!, after!))
    expect(await readFile(join(b, 'styles.css'), 'utf8'), step).toBe(await readFile(join(a, 'styles.css'), 'utf8'))
  }
  expect(worst).toBeLessThan(0.005)
  measure(`${STEPS.length} steps, screenshots differ by up to ${percent(worst)}`)
  await recorder.remove()
  await extension.remove()
})

test('C36 a tab opened in the background leaves the recording where it was', async ({ open }) => {
  const recorder = await open(`${DEV_URL}/`)
  await recorder.record()
  await recorder.page.getByRole('link', { name: 'Choose delivery' }).click({ modifiers: ['ControlOrMeta'] })
  const step = await readStep(await recorder.confirmed('link "Choose delivery"'))
  expect(step.url).toBe(`${DEV_URL}/`)
})

test('C36 the bar says when nothing listens, and works once something does', async ({ open }) => {
  const recorder = await open(`${DEV_URL}/`)
  const { button, status, project } = recorder
  const { receiver, port } = recorder.session as Opened
  await receiver.close()
  await expect(status).toContainText('npx sketchover listen')
  await button('Record').click()
  await expect(status).toContainText('npx sketchover listen')

  // Chrome stops an idle worker after 30 seconds.
  const cdp = await recorder.session.context.browser()!.newBrowserCDPSession()
  const { targetInfos } = await cdp.send('Target.getTargets')
  await cdp.send('Target.closeTarget', { targetId: targetInfos.find(({ type }) => type === 'service_worker')!.targetId })

  const kept: string[] = []
  const again = await listen({ cwd: project, port, unsaved: (flow) => kept.push(flow) })
  await recorder.record()
  await again.close()
  expect(kept).toEqual(['untitled'])
  await expect(status).toContainText('npx sketchover listen')
})

test('C36 the button also puts the bar away', async ({ open }) => {
  const recorder = await open(`${DEV_URL}/`)
  const { press } = recorder.session as Opened
  await press()
  await expect(recorder.bar).toHaveCount(0)
  await recorder.page.reload()
  await expect(recorder.page.getByRole('heading')).toHaveText('Your cart')
  await expect(recorder.bar).toHaveCount(0)
  await press()
  await recorder.record()
  await press()
  await expect(recorder.button('Stop')).toBeVisible()
})

test('C36 only the extension can reach the receiver', async ({ open }) => {
  const recorder = await open(`${DEV_URL}/`)
  const { port } = recorder.session as Opened
  const own = `chrome-extension://${EXTENSION_ID}`
  const post = (path: string, headers: Record<string, string>) => fetch(`http://127.0.0.1:${port}/${path}`, { method: 'POST', body: '[]', headers })
  for (const headers of [{}, { Origin: DEV_URL }, { Origin: 'null' }, { Origin: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }] as Record<string, string>[])
    for (const path of ['connect', 'event', 'result']) expect((await post(path, headers)).status, JSON.stringify(headers)).toBe(403)
  // Another Chrome profile with the extension.
  expect((await post('connect', { Origin: own })).status).toBe(409)
})
