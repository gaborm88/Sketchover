import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { chmod, readdir, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { PNG } from 'pngjs'
import { DEV_URL, difference, measure, percent, PROD_URL, readStep, test } from './helpers.ts'
import { run } from './plan-helpers.ts'

test('C4 clicks, labels, keyboard changes and Snap', async ({ open }) => {
  const recorder = await open(`${DEV_URL}/delivery.html`)
  const { page } = recorder
  await recorder.record()

  await page.getByText('Express delivery').click()
  const step = await readStep(await recorder.confirmed('radio "Express delivery"'))
  expect(step.interaction).toMatchObject({ kind: 'click', element: { type: 'radio', name: 'Express delivery', component: 'DeliveryOptions' } })
  expect(await page.locator(step.interaction.element.selector).getAttribute('type')).toBe('radio')
  expect(step.interaction.element.box.width).toBeGreaterThan(0)
  const before = await readFile(join(await recorder.stepDir(1), 'dom.html'), 'utf8')
  expect(before).toContain(`data-dm-id="${step.interaction.element.elementId}"`)
  // Every element names its component, not only the clicked one.
  expect(before.match(/<label [^>]*data-dm-component="DeliveryOptions"/g)).toHaveLength(3)
  expect(before).toMatch(/<canvas [^>]*data-dm-component="RouteMap"/)

  await page.getByRole('radio', { name: 'Standard delivery' }).click()
  await recorder.confirmed('radio "Standard delivery"')
  await page.keyboard.press('ArrowDown')
  await recorder.confirmed('radio "Express delivery"')
  await page.getByRole('checkbox').click()
  await recorder.confirmed('checkbox "Leave it at the door"')
  await page.keyboard.press('Space')
  await recorder.confirmed('checkbox "Leave it at the door"')
  await page.getByText('Leave it at the door', { exact: true }).click()
  await recorder.confirmed('checkbox "Leave it at the door"')
  await page.getByRole('link', { name: 'Enter your details' }).click()
  await recorder.confirmed('link "Enter your details"')
  await page.waitForURL('**/details.html')

  await page.getByLabel('Country').focus()
  await page.keyboard.press('ArrowDown')
  await recorder.confirmed('select "Country"')
  await page.getByLabel('Country').click()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await recorder.confirmed('select "Country"')

  const flow = await recorder.save('checkout')
  const saved = JSON.parse(await readFile(join(flow, 'flow.json'), 'utf8'))
  expect(saved.steps).toHaveLength(recorder.steps)
  expect((await readdir(flow)).sort()).toEqual(['assets', 'flow.json', 'steps'])
  expect((await readdir(join(flow, 'steps', '01'))).sort()).toEqual(['dom.html', 'screenshot.png', 'step.json', 'styles.css'])
  measure(`${recorder.steps} steps for ${recorder.steps - 1} interactions`)
})

test('C4 a text field counts once, when committed', async ({ open }) => {
  const recorder = await open(`${DEV_URL}/details.html`, { maskInputs: false })
  const { page } = recorder
  await recorder.record()
  await page.getByLabel('Full name').focus()
  await page.keyboard.type('Aino')
  await page.waitForTimeout(1500)
  await expect(recorder.status).toHaveText('Recorded: start · step 1')
  await page.keyboard.press('Tab')
  await recorder.confirmed('text field "Full name"')

  // Leaving the field by submitting the form gives the field's step and the click's step.
  await page.getByLabel('Full name').focus()
  await page.keyboard.type(' Virtanen')
  await page.waitForTimeout(1500)
  await page.getByRole('button', { name: 'Review order' }).click()
  await expect(recorder.status).toHaveText('Recorded: button "Review order" · step 4')
  const field = await readStep(await recorder.stepDir(3))
  expect(field.interaction).toMatchObject({ kind: 'input', element: { name: 'Full name' } })
  expect(field.url).toContain('/details.html')
  expect(await readFile(join(await recorder.stepDir(3), 'dom.html'), 'utf8')).toContain('Deliver to Aino Virtanen')
  expect((await readStep(await recorder.stepDir(4))).url).toContain('/review.html')
  measure('text field once')
})

test('C4 Snap keeps a menu open', async ({ open }) => {
  const recorder = await open(`${DEV_URL}/`)
  const { page, button } = recorder
  await recorder.record()
  await page.getByRole('button', { name: 'Options' }).click()
  await recorder.confirmed('button "Options"')
  await button('Snap (Alt+Shift+S)').click()
  const stepDir = await recorder.confirmed('snap')
  await expect(page.getByRole('menu')).toBeVisible()
  expect(await readFile(join(stepDir, 'dom.html'), 'utf8')).toContain('Save for later')
  await page.getByRole('menuitem', { name: 'Remove' }).click()
  await recorder.confirmed('menuitem "Remove"')
  measure('Snap with open menu')
})

test('C5 the bar survives navigation and stays out of the way', async ({ open, viewer }) => {
  const recorder = await open(`${DEV_URL}/`)
  const { page, bar } = recorder
  const boxes = () =>
    [...document.body.querySelectorAll('*')].map((el) => {
      const { x, y, width, height } = el.getBoundingClientRect()
      return [el.localName, x, y, width, height]
    })
  const plain = await viewer.newPage({ viewport: { width: 1440, height: 900 } })
  await plain.goto(`${DEV_URL}/`, { waitUntil: 'networkidle' })
  await recorder.record()
  await expect(bar.getByRole('button', { name: 'Stop' })).toBeVisible()
  const withBar = await page.evaluate(boxes)
  expect(withBar).toEqual(await plain.evaluate(boxes))

  const stepDir = await recorder.stepDir(1)
  expect(await readFile(join(stepDir, 'dom.html'), 'utf8')).not.toMatch(/design-mode-bar|Snap/)
  const saved = PNG.sync.read(await readFile(join(stepDir, 'screenshot.png')))
  const pixels = difference(PNG.sync.read(await plain.screenshot()), saved)
  expect(pixels).toBe(0)

  await page.getByRole('link', { name: 'Choose delivery' }).click()
  await recorder.confirmed('link "Choose delivery"')
  await page.waitForURL('**/delivery.html')
  await expect(recorder.status).toHaveText('Recorded: link "Choose delivery" · step 2')
  await expect(recorder.button('Stop')).toBeEnabled()
  await page.getByRole('checkbox').click()
  await recorder.confirmed('checkbox "Leave it at the door"')
  measure(`${withBar.length} elements unmoved, bar in screenshot ${percent(pixels)}`)
})

test('C5 Undo step removes the last step, but not the starting state', async ({ open }) => {
  const recorder = await open(`${DEV_URL}/delivery.html`)
  const { page, button, status } = recorder
  await recorder.record()
  await page.getByText('Express delivery').click()
  await recorder.confirmed('radio "Express delivery"')
  await page.getByRole('checkbox').click()
  await expect(status).toHaveText('Recorded: checkbox "Leave it at the door" · step 3')
  await button('Undo step').click()
  await expect(status).toHaveText('Removed: checkbox "Leave it at the door" · 2 left')
  // The next step takes the number that became free.
  await page.getByRole('radio', { name: 'Standard delivery' }).click()
  await recorder.confirmed('radio "Standard delivery"')
  await button('Undo step').click()
  await expect(status).toHaveText(/ · 2 left$/)
  await button('Undo step').click()
  await expect(status).toHaveText(/ · 1 left$/)
  await button('Undo step').click()
  await expect(status).toHaveText('There is no step to undo')
  const flow = await recorder.save('checkout')
  expect(JSON.parse(await readFile(join(flow, 'flow.json'), 'utf8')).steps).toMatchObject([{ step: '01', interaction: { kind: 'start' } }])
  expect(await readdir(join(flow, 'steps'))).toEqual(['01'])
  measure('steps undone down to the start')
})

test('C5 while recording, the bar can shrink to Stop, also on the next page', async ({ open }) => {
  const recorder = await open(`${DEV_URL}/`)
  const { page, bar, button, status } = recorder
  await expect(button('Hide')).toHaveCount(0)
  await recorder.record()
  await button('Hide').click()
  await expect(bar.getByRole('button')).toHaveText(['Stop', 'Show'])
  await expect(status).toBeHidden()
  await page.getByRole('link', { name: 'Choose delivery' }).click()
  await page.waitForURL('**/delivery.html')
  await expect(bar.getByRole('button')).toHaveText(['Stop', 'Show'])
  await button('Show').click()
  await recorder.confirmed('link "Choose delivery"')
  await button('Hide').click()
  await recorder.save('checkout')
  measure('shrinks to Stop')
})

test('C4 a page that no click led to is a step, such as a captcha and what follows it', async ({ open }) => {
  const html = (title: string, body: string) => `<!doctype html><title>${title}</title><h1>${title}</h1>${body}`
  const pages: Record<string, string> = {
    // Like a search field that handles Enter itself.
    '/': html('Search', `<input aria-label="Query" onkeydown="if (event.key === 'Enter') location.href = '/check'">`),
    '/check': html('Are you human?', `<iframe></iframe><script>
      document.querySelector('iframe').src = 'http://127.0.0.1:' + location.port + '/frame'
      onmessage = () => (location.href = '/results')</script>`),
    '/frame': `<!doctype html><button onclick="parent.postMessage('solved', '*')">I am human</button>`,
    '/results': html('Results', '<p>Ten blue links</p>'),
  }
  const server = createServer((request, response) => void response.setHeader('Content-Type', 'text/html').end(pages[request.url!] ?? '')).listen(0)
  await once(server, 'listening')
  const recorder = await open(`http://localhost:${(server.address() as AddressInfo).port}/`)
  const { page } = recorder
  await recorder.record()
  await page.getByLabel('Query').click()
  await recorder.confirmed('text field "Query"')
  await page.keyboard.press('Enter')
  const check = await recorder.confirmed('new page')
  expect(await readStep(check)).toMatchObject({ title: 'Are you human?', interaction: { kind: 'page' } })
  // The frame is kept as a picture.
  expect(await readFile(join(check, 'dom.html'), 'utf8')).toMatch(/<iframe[^>]*background:/)
  await page.frameLocator('iframe').getByRole('button').click()
  expect(await readStep(await recorder.confirmed('new page'))).toMatchObject({ title: 'Results' })
  // Loading the same page again shows nothing new.
  await page.reload()
  await recorder.button('Snap (Alt+Shift+S)').click()
  await recorder.confirmed('snap')
  server.closeAllConnections()
  server.close()
  measure('pages without a click recorded')
})

test('C5 the bar follows into a new tab', async ({ open, extension }) => {
  const recorder = await open(`${DEV_URL}/`)
  await recorder.record()
  const link = recorder.page.getByRole('link', { name: 'Choose delivery' })
  await link.evaluate((el) => el.setAttribute('target', '_blank'))
  const [tab] = await Promise.all([recorder.session.context.waitForEvent('page'), link.click()])
  await recorder.confirmed('link "Choose delivery"')
  const status = tab.locator('design-mode-bar').getByRole('status')
  // The extension shows the new tab in the step of the click itself, because Chrome can no longer take a picture of the old one.
  if (!extension) await expect(status).toHaveText('Recorded: new page · step 3')
  await tab.getByRole('checkbox').click()
  await expect(status).toHaveText(`Recorded: checkbox "Leave it at the door" · step ${extension ? 3 : 4}`)
  measure('works in a new tab')
})

test('C5 Save and plan opens the plan in a new tab, for the agent to join', async ({ open }) => {
  const recorder = await open(`${DEV_URL}/`)
  await recorder.record()
  await recorder.button('Stop').click()
  await recorder.bar.getByLabel('Flow name').fill('checkout')
  const [tab] = await Promise.all([recorder.session.context.waitForEvent('page'), recorder.button('Save and plan').click()])
  await expect(recorder.status).toHaveText(/^Saved flow "checkout"\. Its plan is open in a new tab/)
  await expect(tab.locator('.strip button')).toHaveCount(1)
  await expect(tab.locator('design-mode-bar')).toHaveCount(0)
  const { code, stdout } = await run(recorder.project, ['poll', '--timeout', '1']).done
  expect(code).toBe(0)
  expect(JSON.parse(stdout).messages).toEqual([])
  await tab.close()
  await expect.poll(() => existsSync(join(recorder.project, '.sketchover', 'session.json'))).toBe(false)
  measure('plan tab joined by poll, closed with the tab')
})

test('C5 the bar can be used while a modal dialog is open', async ({ open }) => {
  const recorder = await open(`${DEV_URL}/`)
  await recorder.record()
  await recorder.page.evaluate(() => {
    const dialog = document.createElement('dialog')
    dialog.textContent = 'Are you sure?'
    document.body.append(dialog)
    dialog.showModal()
  })
  await recorder.button('Snap (Alt+Shift+S)').click()
  await recorder.confirmed('snap')
  measure('usable over a modal')
})

test('C5 the bar reports a failed capture', async ({ open }) => {
  const recorder = await open(`${DEV_URL}/delivery.html`)
  await recorder.record()
  const steps = join(await recorder.recordingDir(), 'steps')
  await chmod(steps, 0o500)
  await recorder.page.getByRole('checkbox').click()
  await expect(recorder.status).toContainText('Capture failed: checkbox "Leave it at the door"')
  expect(await readdir(steps)).toEqual(['01'])
  await chmod(steps, 0o700)
  await recorder.page.getByRole('checkbox').click()
  await recorder.confirmed('checkbox "Leave it at the door"')
  measure('failure reported')
})

test('C6 nothing is recorded before the warning is accepted', async ({ open }) => {
  const recorder = await open(`${DEV_URL}/delivery.html`)
  const { page, button, status, bar, project } = recorder
  await page.getByRole('checkbox').click()
  await button('Record').click()
  await expect(status).toHaveText("Captured pages, including any customer data on them, can be sent to your agent's model.")
  await page.getByText('Express delivery').click()
  await page.waitForTimeout(1500)
  expect(await readdir(project)).toEqual(['.gitignore'])
  await button('Cancel').click()
  await expect(button('Record')).toBeEnabled()
  await expect(button('Snap (Alt+Shift+S)')).toBeDisabled()
  expect(await readdir(project)).toEqual(['.gitignore'])
  expect(await readFile(join(project, '.gitignore'), 'utf8')).toBe('.sketchover/\n')

  await recorder.record()
  await recorder.save('first')
  await button('Record').click()
  await expect(status).toHaveText('Recorded: start · step 1')
  await expect(bar.getByText('customer data')).toHaveCount(0)
  measure('0 files before acceptance')
})

for (const maskInputs of [true, false]) {
  test(`C7 typed values with maskInputs ${maskInputs ? 'on' : 'off'}`, async ({ open }) => {
    const typed = 'Zyx Quorvath & Sons 48213'
    const recorder = await open(`${PROD_URL}/details.html`, { maskInputs })
    const { page } = recorder
    await recorder.record()
    await page.getByLabel('Full name').focus()
    await page.keyboard.type(typed)
    await recorder.button('Snap (Alt+Shift+S)').click()
    const snapDir = await recorder.confirmed('snap')
    const repeated = await page.getByTestId('greeting').evaluate((greeting) => {
      const range = document.createRange()
      range.selectNode(greeting.lastChild!) // "Deliver to " is a text of its own.
      const { x, y, width, height } = range.getBoundingClientRect()
      return { x, y, width, height }
    })
    const areas = [(await page.getByLabel('Full name').boundingBox())!, repeated]
    await page.keyboard.press('Tab')
    await recorder.confirmed('text field "Full name"')
    await page.getByRole('button', { name: 'Review order' }).click()
    await recorder.confirmed('button "Review order"')
    expect(page.url()).toContain('name=Zyx')
    const flow = await recorder.save('masked')

    const files = (await readdir(flow, { recursive: true })).filter((file) => /\.(html|css|json)$/.test(file))
    const texts = await Promise.all(files.map((file) => readFile(join(flow, file), 'utf8')))
    const leaks = files.filter((_, i) => /quorvath|48213/i.test(texts[i]!))
    const image = PNG.sync.read(await readFile(join(flow, 'steps', snapDir.slice(-2), 'screenshot.png')))
    const colours = areas.map((area) => coloursIn(image, area))
    if (!maskInputs) {
      // The same checks find the value when it is there.
      expect(leaks.length).toBeGreaterThan(0)
      for (const count of colours) expect(count).toBeGreaterThan(10)
      return
    }
    expect(leaks).toEqual([])
    expect(colours).toEqual([1, 1])
    measure(`0 of ${files.length} text files contain the value, field masked in screenshot`)
  })
}

test('C7 a value stays masked after the app clears its field', async ({ open }) => {
  const recorder = await open(`${DEV_URL}/details.html`)
  const { page } = recorder
  await page.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', '<input aria-label="New item"><ul></ul>')
    const field = document.querySelector<HTMLInputElement>('body > input')!
    field.onkeydown = ({ key }) => {
      if (key !== 'Enter') return
      document.querySelector('ul')!.insertAdjacentHTML('beforeend', `<li>${field.value}</li>`)
      field.value = ''
    }
  })
  await recorder.record()
  await page.getByLabel('New item').focus()
  for (const item of ['Quorvath lamp', 'Zyx chair']) {
    await page.keyboard.type(item)
    await page.keyboard.press('Enter')
  }
  await recorder.button('Snap (Alt+Shift+S)').click()
  const html = await readFile(join(await recorder.confirmed('snap'), 'dom.html'), 'utf8')
  expect(html).toContain('<li')
  expect(html).not.toMatch(/quorvath|zyx/i)
  measure('earlier values masked too')
})

function coloursIn(image: PNG, { x, y, width, height }: { x: number; y: number; width: number; height: number }) {
  const colours = new Set<number>()
  for (let row = Math.ceil(y); row < Math.floor(y + height); row++)
    for (let column = Math.ceil(x); column < Math.floor(x + width); column++)
      colours.add(image.data.readUInt32BE((row * image.width + column) * 4))
  return colours.size
}
