import { expect } from '@playwright/test'
import { STEP_LIMIT_MS } from '../src/capture/capture.ts'
import { DEV_URL, measure, test } from './helpers.ts'

test('C8 a page that polls forever', async ({ open }) => {
  const recorder = await open(`${DEV_URL}/review.html`)
  let polls = 0
  recorder.page.on('request', (request) => {
    if (request.url().endsWith('/api/status')) polls++
  })
  await recorder.button('Record').click()
  const times: number[] = []
  const timed = async (label: string, act: () => Promise<unknown>) => {
    const start = Date.now()
    await act()
    await recorder.confirmed(label)
    times.push(Date.now() - start)
  }
  await timed('start', () => recorder.button('Accept and record').click())
  await timed('button "Receipt"', () => recorder.page.getByRole('button', { name: 'Receipt' }).click())
  await timed('snap', () => recorder.button('Snap (Alt+Shift+S)').click())
  expect(polls).toBeGreaterThan(20)
  for (const time of times) expect(time).toBeLessThanOrEqual(STEP_LIMIT_MS)
  measure(`slowest step ${Math.max(...times)} ms of ${STEP_LIMIT_MS} ms, ${polls} polls meanwhile`)
})
