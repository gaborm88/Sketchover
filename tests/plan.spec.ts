import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, mkdir, readdir, readFile, stat, symlink, writeFile } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect } from '@playwright/test'
import { PNG } from 'pngjs'
import type { Operation } from '../src/plan/types.ts'
import { fidelity, measure, percent, PIXEL_LIMIT } from './helpers.ts'
import { compare, pictureOf, redesign, run, sendAnnotations, specOf, STEPS, test } from './plan-helpers.ts'

const worst = (ratios: number[]) => percent(Math.max(...ratios))

async function hashOf(dir: string) {
  const hash = createHash('sha256')
  for (const file of (await readdir(dir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort())
    hash.update(file).update(await readFile(file))
  return hash.digest('hex')
}

test('C10 steps in the frame look like their files', async ({ plan, viewer }) => {
  const full: number[] = []
  for (const step of STEPS) {
    const live = await plan.look(step, 'original')
    const result = await fidelity(viewer, live, join(plan.flowDir, 'steps', step))
    expect.soft(result, `step ${step}`).toMatchObject({ pass: true, sameText: true, requests: [] })
    full.push(result.pixels)
    const changed = await plan.look(step, 'plan')
    expect.soft(compare(live.image, changed.image), `step ${step} without changes`).toBe(0)
  }
  measure(`${STEPS.length} steps, at most ${worst(full)}`)
})

test('C10 a smaller window only scales the step', async ({ plan, viewer }) => {
  const size = { width: 1000, height: 640 }
  await plan.page.setViewportSize(size)
  const offline = await viewer.newContext({ viewport: size, offline: true })
  const page = await offline.newPage()
  const small: number[] = []
  for (const step of STEPS) {
    const { image, text, box } = await plan.look(step, 'original')
    expect(box.width).toBeLessThan(700)
    // The file from disk, scaled by the browser in the same way.
    const file = join(plan.flowDir, 'steps', step, 'scaled.html')
    await writeFile(file, `<body style="margin:0;background:#24262d"><iframe sandbox="allow-same-origin" src="dom.html" style="position:absolute;left:${box.x}px;top:${box.y}px;width:1440px;height:900px;border:0;background:#fff;transform-origin:0 0;transform:scale(${box.width / 1440})">`)
    await page.goto(pathToFileURL(file).href)
    const expected = PNG.sync.read(await page.screenshot({ animations: 'disabled', clip: box }))
    const pixels = compare(image, expected)
    expect.soft(pixels, `step ${step}`).toBeLessThanOrEqual(PIXEL_LIMIT)
    expect.soft(text).toBe(await page.frameLocator('iframe').locator('body').innerText())
    small.push(pixels)
  }
  measure(`smaller window at most ${worst(small)}`)
})

test('C10 links and forms in the frame do nothing', async ({ plan }) => {
  const { page } = plan
  for (const [step, selector] of [['01', 'main > a'], ['07', 'button']] as const) {
    const frame = await plan.show(step, 'original')
    const urlOf = () => frame.evaluate((el: HTMLIFrameElement) => el.contentWindow!.location.href)
    const before = await urlOf()
    const box = (await page.frameLocator('iframe[title=Original]').locator(selector).first().boundingBox())!
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'middle' })
    // The keyboard does not get into the frame either.
    await page.locator('.views button').last().focus()
    for (let i = 0; i < 30; i++) {
      await page.keyboard.press('Tab')
      expect(await page.evaluate(() => document.activeElement?.localName)).not.toBe('iframe')
    }
    expect(await urlOf()).toBe(before)
  }
  expect(page.context().pages()).toHaveLength(1)
})

test('C10 keys and side by side', async ({ plan }) => {
  const { page } = plan
  const current = page.locator('.strip [aria-current=step]')
  const [original, planned] = [page.locator('iframe[title=Original]'), page.locator('iframe[title=Plan]')]
  await plan.apply({ op: 'setText', step: '05', target: await plan.idOf('05', 'main > h1'), text: 'Where to?' })
  await plan.show('04', 'plan')
  await page.keyboard.press('ArrowRight')
  await expect(current).toContainText('05')
  await page.keyboard.press('o')
  await expect(original).toBeVisible()
  await expect(planned).toBeHidden()
  // In a field, the keys are for typing.
  await page.getByLabel('Message').focus()
  await page.keyboard.type('o')
  await page.keyboard.press('ArrowLeft')
  await expect(page.getByLabel('Message')).toHaveValue('o')
  await expect(current).toContainText('05')
  await page.getByLabel('Message').fill('')

  await page.getByRole('button', { name: 'Side by side' }).click()
  await expect(page.frameLocator('iframe[title=Plan]').getByText('Where to?')).toBeVisible()
  const [left, right] = [(await original.boundingBox())!, (await planned.boundingBox())!]
  expect(left.width).toBeCloseTo(right.width)
  expect(right.x).toBeGreaterThan(left.x + left.width)
  // Each side is annotated as its own view, with the mark on the element.
  for (const [i, title] of ['Original', 'Plan'].entries()) {
    const box = (await page.frameLocator(`iframe[title=${title}]`).getByText('Express delivery').boundingBox())!
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    const mark = (await page.locator('.mark', { has: page.locator('b') }).nth(i).boundingBox())!
    expect(Math.abs(mark.x - box.x)).toBeLessThan(3)
    expect(Math.abs(mark.y - box.y)).toBeLessThan(3)
  }
  await page.getByLabel('Message').fill('Compare')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.locator('.chat')).toContainText('Compare')
  const { messages } = JSON.parse((await plan.dm('poll')).stdout)
  expect(messages[0].annotations.map(({ view }: { view: string }) => view)).toEqual(['original', 'plan'])
  expect(messages[0].annotations[0].box).toEqual(messages[0].annotations[1].box)

  await plan.apply({ op: 'removeStep', step: '05' })
  await expect(original).toBeVisible()
  await expect(planned).toBeHidden()
  await expect(page.locator('.removed')).toBeVisible()
  measure('arrow keys, O and side by side')
})

test('C11 a line in the chat shows what it is about', async ({ plan }) => {
  const { page } = plan
  await sendAnnotations(plan, 'Drop the map')
  const canvas = await plan.idOf('05', 'canvas')
  await plan.apply(
    { op: 'remove', step: '05', target: canvas },
    { op: 'setText', step: '07', target: await plan.idOf('07', 'button'), text: 'Continue' },
  )
  const at = (selector: string, title: string) => expect(async () => {
    const [spot, box] = [(await page.locator('.spot').boundingBox())!, (await page.frameLocator(`iframe[title=${title}]`).locator(selector).first().boundingBox())!]
    expect(Math.abs(spot.x - box.x)).toBeLessThan(3)
    expect(Math.abs(spot.y - box.y)).toBeLessThan(3)
  }).toPass({ timeout: 10_000 })
  const chat = page.locator('.chat')
  await chat.getByRole('button', { name: 'Changed the text' }).click()
  await expect(page.locator('.strip [aria-current=step]')).toContainText('07')
  await expect(page.locator('.spot')).toBeVisible()
  await at('button', 'Plan')
  // What is gone from the plan is shown in the original.
  await chat.getByRole('button', { name: 'Removed canvas' }).click()
  await expect(page.locator('.strip [aria-current=step]')).toContainText('05')
  await expect(page.locator('iframe[title=Original]')).toBeVisible()
  await expect(page.locator('.spot')).toBeVisible()
  await at('canvas', 'Original')
  await chat.getByRole('button', { name: 'Express delivery' }).click()
  await expect(page.locator('iframe[title=Plan]')).toBeVisible()
  await expect(page.locator('.spot')).toBeVisible()
  await at('fieldset label:nth-of-type(2) span', 'Plan')
  await page.locator('.strip button').first().click()
  await expect(page.locator('.spot')).toHaveCount(0)
  measure('annotations and changes shown on their step')
})

test('C11 a message reaches the agent and the reply reaches the panel', async ({ plan }) => {
  const { page, project } = plan
  const agent = page.locator('.agent')
  expect((await plan.dm('poll', '--timeout', '1')).stdout.trim()).toBe('{"messages":[]}')

  // Killed while it waits, before there is a message.
  const killed = run(project, ['poll'])
  await expect(agent).toContainText('waiting')
  killed.child.kill('SIGKILL')
  await killed.done
  await expect(agent).toContainText('No agent')

  const waiting = run(project, ['poll'])
  await expect(agent).toContainText('waiting')
  await sendAnnotations(plan, 'Drop the map')
  const first = JSON.parse((await waiting.done).stdout)
  await expect(agent).toContainText('working')
  expect(first.messages).toHaveLength(1)
  expect(first.messages[0]).toMatchObject({
    text: 'Drop the map',
    annotations: [
      { kind: 'element', step: '05', text: 'Express delivery', component: 'DeliveryOptions', selector: expect.stringContaining('fieldset') },
      { kind: 'area', step: '05', component: 'RouteMap', elementId: await plan.idOf('05', 'canvas'), selector: '#root > main > canvas' },
    ],
  })
  const [element, area] = first.messages[0].annotations
  expect(element.elementId).toBe(await plan.idOf('05', 'fieldset label:nth-of-type(2) span'))
  expect(element.box.width).toBeGreaterThan(50)
  expect([area.box.width, area.box.height]).toEqual([100, 50])
  for (const { original } of first.steps) for (const file of Object.values(original)) expect(existsSync(file as string)).toBe(true)

  // That poll is gone and nobody replied, so the next one gets the message again.
  expect(JSON.parse((await plan.dm('poll')).stdout).messages).toEqual(first.messages)
  const { screenshots } = await plan.apply({ op: 'remove', step: '05', target: area.elementId })
  expect(screenshots.map(({ step }) => step)).toEqual(['05'])
  expect((await stat(screenshots[0]!.path)).size).toBeGreaterThan(1000)
  await expect(page.locator('.chat')).toContainText('Done')
  await expect(page.locator('.chat')).toContainText('Removed canvas in RouteMap')
  await expect(page.frameLocator('iframe[title=Plan]').locator('canvas')).toHaveCount(0)
  expect((await plan.dm('poll', '--timeout', '1')).stdout.trim()).toBe('{"messages":[]}')

  expect((await plan.dm('end')).code).toBe(0)
  await expect.poll(() => existsSync(join(project, '.sketchover/session.json'))).toBe(false)
  expect((await plan.dm('poll')).stderr).toContain('No plan is open')
  measure('element and area delivered, killed polls lose nothing')
})

test('C34 the user renames the plan and a step, and removes a step, in the panel', async ({ plan }) => {
  const { page, project } = plan
  const planName = page.getByLabel('Plan name')
  await expect(planName).toHaveValue('redesign')
  await planName.fill('Shorter Checkout')
  await planName.press('Enter')
  await expect(page).toHaveTitle('Plan: shorter-checkout')
  await expect(planName).toHaveValue('shorter-checkout')
  expect(existsSync(join(project, '.sketchover/plans/shorter-checkout/changes.json'))).toBe(true)
  expect(existsSync(plan.planDir)).toBe(false)

  // The name of a step is kept in the flow.
  await plan.show('02', 'plan')
  const stepName = page.getByLabel('Name of step 02')
  await stepName.fill('Delivery')
  await stepName.press('Enter')
  await expect(page.locator('.strip button', { hasText: '02 Delivery' })).toBeVisible()
  expect(JSON.parse(await readFile(join(plan.flowDir, 'steps/02/step.json'), 'utf8')).title).toBe('Delivery')
  await stepName.fill('Not this')
  await stepName.press('Escape')
  await expect(stepName).toHaveValue('Delivery')

  // The agent hears of a removed step.
  const waiting = run(project, ['poll'])
  await expect(page.locator('.agent')).toContainText('waiting')
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: 'Remove step' }).click()
  expect(JSON.parse((await waiting.done).stdout).messages).toMatchObject([{ text: 'I removed step 02.' }])
  await expect(page.locator('.strip button', { hasText: '02 Delivery' })).toContainText('Removed')
  await expect(page.getByRole('button', { name: 'Remove step' })).toBeDisabled()

  const saved = await plan.dm('save')
  expect(saved.stdout).toContain(join('plans', 'shorter-checkout', 'plan.html'))
  measure('plan and step renamed, step removed from the panel')
})

test('C12 every operation changes the plan and not the original', async ({ plan }) => {
  const before = await hashOf(plan.flowDir)
  const originals = new Map<string, PNG>()
  for (const step of STEPS) originals.set(step, (await plan.look(step, 'original')).image)
  const id = (step: string, selector: string) => plan.idOf(step, selector)
  const [title, options, map, link] = [await id('05', 'main > h1'), await id('05', 'fieldset'), await id('05', 'canvas'), await id('05', 'a')]
  const form = await id('07', 'form')

  const { changes } = await plan.apply(
    { op: 'setText', step: '05', target: title, text: 'Where <to>?' },
    { op: 'move', step: '05', target: map, position: 'before', to: options },
    { op: 'insert', step: '05', target: options, position: 'after', from: { step: '07', element: form } },
    { op: 'insert', step: '05', target: title, position: 'into', component: 'Badge', html: '<b class="x">New <i>one</i></b>' },
    { op: 'replace', step: '05', target: link, component: 'PayBar', html: '<button>Pay</button>' },
    { op: 'setText', step: '05', target: 'op5-1', text: 'Pay now' },
    { op: 'move', step: '04', target: await id('04', 'canvas'), position: 'after', to: await id('04', 'main > h1') },
    { op: 'move', step: '04', target: await id('04', 'fieldset'), position: 'into', to: await id('04', 'main') },
    { op: 'remove', step: '08', target: await id('08', 'h1') },
    { op: 'replace', step: '08', target: await id('08', 'p'), from: { step: '04', element: await id('04', 'canvas') } },
    { op: 'removeStep', step: '06' },
    { op: 'moveStep', step: '09', position: 'before', to: '02' },
  )
  expect(changes.map(({ added }) => added)).toEqual([undefined, undefined, 'op3-1', 'op4-1', 'op5-1', undefined, undefined, undefined, undefined, 'op10-1', undefined, undefined])
  const children = async (step: string, parent: string) => {
    const page = await plan.open(step)
    const ids = await page.locator(`${parent} > *`).evaluateAll((all) => all.map((el) => el.getAttribute('data-dm-id')))
    const text = await page.locator(parent).innerText()
    await page.close()
    return { ids, text }
  }
  const main = await children('05', 'main')
  expect(main.ids.slice(0, 4)).toEqual([title, map, options, 'op3-1'])
  expect(main.ids).toContain('op5-1')
  expect(main.ids).not.toContain(link)
  expect(main.text).toContain('Where <to>?New one')
  expect(main.text).toContain('Pay now')
  expect(main.text).toContain('Review order')
  const moved = (await children('04', 'main')).ids
  expect(moved.slice(0, 2)).toEqual([await id('04', 'main > h1'), await id('04', 'canvas')])
  expect(moved.at(-1)).toBe(await id('04', 'fieldset'))
  const review = await children('08', 'main')
  expect(review.ids).toContain('op10-1')
  expect(review.ids).not.toContain(await id('08', 'h1'))
  await expect(plan.page.locator('.strip button')).toHaveText([/^01/, /^09/, /^02/, /^03/, /^04/, /^05/, /^06.*Removed$/, /^07/, /^08/])

  for (const step of STEPS) expect.soft(compare((await plan.look(step, 'original')).image, originals.get(step)!), `original of step ${step}`).toBe(0)
  expect(await hashOf(plan.flowDir)).toBe(before)
  measure(`${changes.length} operations, originals unchanged`)
})

test('C12 undo takes back the last change, by the user or the agent', async ({ plan }) => {
  const { page } = plan
  const title = await plan.idOf('05', 'main > h1')
  const heading = page.frameLocator('iframe[title=Plan]').locator('main > h1')
  const recorded = (await plan.look('05', 'plan')).text
  const operations = async () => JSON.parse(await readFile(join(plan.planDir, 'changes.json'), 'utf8')).operations.length
  await plan.apply({ op: 'setText', step: '05', target: title, text: 'First' })
  await plan.apply({ op: 'setText', step: '05', target: title, text: 'Second' }, { op: 'remove', step: '04', target: await plan.idOf('04', 'canvas') })
  await expect(heading).toHaveText('Second')

  const waiting = run(plan.project, ['poll'])
  await expect(page.locator('.agent')).toContainText('waiting')
  await page.getByRole('button', { name: 'Undo these 2 changes' }).click()
  await expect(heading).toHaveText('First')
  const { messages, steps } = JSON.parse((await waiting.done).stdout)
  expect(messages).toMatchObject([{ text: expect.stringMatching(/^I took back: .*"Second"; Removed canvas/) }])
  expect(steps.find(({ step }: { step: string }) => step === '04').plan).toBe(null)
  expect(existsSync(join(plan.planDir, 'steps/04'))).toBe(false)
  expect(await operations()).toBe(1)

  // The same number of operations as before the undo, but another text.
  await plan.apply({ op: 'setText', step: '05', target: title, text: 'Third' })
  await expect(heading).toHaveText('Third')
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: 'Remove step' }).click()
  const strip = page.locator('.strip button', { hasText: '05 ' })
  await expect(strip).toContainText('Removed')
  const undone = await plan.dm('undo')
  expect(JSON.parse(undone.stdout).undone).toEqual(['Removed step 05 from the flow'])
  await expect(strip).toContainText('Changed')
  await plan.dm('undo')
  await plan.dm('undo')
  await expect(strip).toContainText('As recorded')
  expect((await plan.look('05', 'plan')).text).toBe(recorded)
  expect(await operations()).toBe(0)
  const none = await plan.dm('undo')
  expect(none.code).toBe(1)
  expect(none.stderr).toContain('There is no change to undo')

  // It stays undone when the plan is opened again.
  await plan.stop()
  await plan.start()
  await expect(page.locator('.undo')).toHaveCount(0)
  measure('one reply at a time, from the panel and the command')
})

test('C12 one bad operation changes nothing', async ({ plan }) => {
  const title = await plan.idOf('05', 'main > h1')
  const main = await plan.idOf('05', 'main')
  await plan.apply({ op: 'setText', step: '05', target: title, text: 'Kept' })
  const before = await hashOf(plan.planDir)
  const good = { op: 'setText', step: '05', target: title, text: 'Lost' }
  const bad: [object, RegExp][] = [
    [{ op: 'explode', step: '05' }, /Operation 2 \(explode\): there is no such operation/],
    [{ op: 'remove', step: '05', target: 'nope' }, /Operation 2 \(remove\): there is no element "nope" in step 05/],
    [{ op: 'remove', step: '05' }, /Operation 2 \(remove\): there is no element/],
    [{ op: 'remove', step: '77', target: title }, /Operation 2 \(remove\): there is no step "77"/],
    [{ op: 'remove', step: '05', target: await plan.idOf('05', 'body') }, /Operation 2 \(remove\): <body> is the page itself/],
    [{ op: 'setText', step: '05', target: main, text: 'x' }, /Operation 2 \(setText\): the element has no text of its own/],
    [{ op: 'move', step: '05', target: main, position: 'into', to: title }, /Operation 2 \(move\): an element cannot be moved next to or into itself/],
    [{ op: 'move', step: '05', target: title, position: 'under', to: main }, /Operation 2 \(move\): an element|Operation 2 \(move\): "position"/],
    [{ op: 'insert', step: '05', target: title, position: 'after', html: '<p>x</p>' }, /Operation 2 \(insert\): it needs either "from"/],
    [{ op: 'insert', step: '05', target: title, position: 'after', html: '<p>1</p><p>2</p>', component: 'X' }, /exactly one element/],
    [{ op: 'insert', step: '05', target: await plan.idOf('05', 'a'), position: 'into', html: '<a href="/">x</a>', component: 'X' }, /HTML does not allow/],
    [{ op: 'insert', step: '05', target: title, position: 'after', from: { step: '01', element: 'nope' } }, /there is no recorded element "nope" in step 01/],
    [{ op: 'moveStep', step: '05', position: 'before', to: '05' }, /Operation 2 \(moveStep\)/],
  ]
  for (const [op, reason] of bad) {
    const { code, stderr } = await plan.reply('Nothing', [good, op] as Operation[])
    expect.soft(code, JSON.stringify(op)).toBe(1)
    expect.soft(stderr).toMatch(reason)
  }
  expect(await hashOf(plan.planDir)).toBe(before)
  await expect(plan.page.locator('.chat')).not.toContainText('Nothing')
  const { text } = await plan.look('05', 'plan')
  expect(text).toContain('Kept')
  measure(`${bad.length} bad lists refused`)
})

test('C13 a copy looks like its source', async ({ plan }) => {
  const cases = [
    { name: 'plain CSS', from: '02', selector: '.item', to: '04' },
    { name: 'Tailwind', from: '05', selector: 'fieldset', to: '07' },
    { name: 'styled-components', from: '07', selector: 'form', to: '08' },
    { name: 'emotion', from: '08', selector: 'main', to: '01' },
  ]
  for (const [i, { name, from, selector, to }] of cases.entries()) {
    const element = await plan.idOf(from, selector)
    await plan.apply({ op: 'insert', step: to, target: await plan.idOf(to, 'h1'), position: 'after', from: { step: from, element } })
    const id = `op${i + 1}-1`
    const source = await pictureOf(await plan.open(from, 'original'), element, null)
    const copy = await pictureOf(await plan.open(to), id, source.box)
    const pixels = compare(source.image, copy.image)
    expect.soft(pixels, name).toBeLessThanOrEqual(PIXEL_LIMIT)
    expect.soft(copy.text, name).toBe(source.text)
    // Measured with the fonts loaded, not before.
    expect.soft(copy.minHeight, name).toBe(source.height)

    // Without the computed styles the same comparison must fail.
    const bare = await plan.open(to)
    await bare.locator(`[data-dm-id^="op${i + 1}-"]`).evaluateAll((all) => all.forEach((el) => el.removeAttribute('style')))
    const plain = await pictureOf(bare, id, source.box)
    const sameSize = plain.image.width === source.image.width && plain.image.height === source.image.height
    const control = sameSize ? compare(source.image, plain.image) : 1
    expect.soft(control, `${name} without styles`).toBeGreaterThan(PIXEL_LIMIT)
    measure(`${name} ${percent(pixels)}, control ${sameSize ? percent(control) : 'another size'}`)

    if (name !== 'plain CSS') continue
    const pseudo = await plan.open(from, 'original')
    expect(await pseudo.locator('.gift').evaluate((el) => getComputedStyle(el, '::before').content)).not.toBe('none')
    await pseudo.close()
    const without = await plan.open(to)
    await without.evaluate(() => document.querySelectorAll('style').forEach((style) => style.textContent!.includes('op1-') && style.remove()))
    const missing = compare(source.image, (await pictureOf(without, id, source.box)).image)
    expect.soft(missing, 'without the pseudo-element').toBeGreaterThan(0)
    measure(`without ::before ${percent(missing)}`)
  }
})

test('C14 flow scope finds the element on every step that has it', async ({ plan }) => {
  const link = await plan.idOf('01', 'main > a')
  const title = await plan.idOf('01', 'h1')
  const again = await plan.idOf('09', 'main > a')
  expect(again.split('-')[0], 'another page load').not.toBe(link.split('-')[0])
  const linksIn = async (step: string) => {
    const page = await plan.open(step)
    const texts = await page.locator('a').allInnerTexts()
    await page.close()
    return texts
  }
  // Negative control: the same tag and text at another place, and the same place with another text.
  expect(await linksIn('05')).toEqual(['Enter your details', 'Choose delivery'])
  const { changes } = await plan.apply(
    { op: 'setText', step: '01', target: link, text: 'Continue', scope: 'flow' },
    { op: 'setText', step: '01', target: title, text: 'Basket', scope: 'flow' },
    { op: 'setText', step: '04', target: await plan.idOf('04', 'a'), text: 'Only here' },
  )
  expect(changes.map(({ steps }) => steps)).toEqual([['01', '02', '03', '09'], ['01', '02', '03', '09'], ['04']])
  for (const step of ['01', '02', '03', '09']) expect(await linksIn(step)).toEqual(['Continue'])
  expect(await linksIn('04')).toEqual(['Only here'])
  expect(await linksIn('05')).toEqual(['Enter your details', 'Choose delivery'])
  measure('found on steps 01, 02, 03 and 09 over 2 page loads, not the same text elsewhere on step 05')
})

test('C15 the saved plan looks like the plan page and can be replayed', async ({ plan, viewer }) => {
  await redesign(plan)
  const notes = join(plan.project, 'notes.md')
  await writeFile(notes, '## Goal\n\nThree steps.\n')
  expect((await plan.dm('save', '--notes', notes)).code).toBe(0)

  const offline = await viewer.newContext({ viewport: { width: 1440, height: 900 }, offline: true })
  const saved = await offline.newPage()
  const requests: string[] = []
  saved.on('request', (request) => /^(file|data|about):/.test(request.url()) || requests.push(request.url()))
  await saved.goto(pathToFileURL(join(plan.planDir, 'plan.html')).href)
  await expect(saved.locator('#step-05 .mark')).toHaveCount(2)
  await expect(saved.locator('#step-05')).toContainText('Put the details here')
  const ratios: number[] = []
  for (const step of STEPS) {
    for (const view of ['original', 'plan'] as const) {
      if (step === '06' && view === 'plan') {
        await expect(saved.locator('#step-06')).toContainText('Removed from the flow')
        continue
      }
      const live = await plan.look(step, view)
      // One frame at its full size.
      const frame = saved.locator(`iframe[title="${view} of step ${step}"]`)
      await frame.evaluate((el) => {
        document.querySelector('#test')?.remove()
        const sheet = document.createElement('style')
        sheet.id = 'test'
        const scaled = `.scaled:has([title="${(el as HTMLIFrameElement).title}"])`
        sheet.textContent = `.view{overflow:visible!important} .mark{display:none} .scaled:not(${scaled}){visibility:hidden} ${scaled}{position:fixed!important;inset:0;transform:none!important;z-index:9;background:#fff}`
        document.head.append(sheet)
      })
      const image = PNG.sync.read(await saved.screenshot({ animations: 'disabled' }))
      const pixels = compare(live.image, image)
      expect.soft(pixels, `${view} of step ${step}`).toBeLessThanOrEqual(PIXEL_LIMIT)
      expect.soft(await frame.contentFrame().locator('body').innerText()).toBe(live.text)
      ratios.push(pixels)
    }
  }
  expect(requests).toEqual([])

  const spec = await specOf(plan.planDir)
  for (const name of ['RouteMap', 'DetailsForm', 'DeliveryOptions', 'CartItem', 'ProgressBar', 'Three steps.']) expect(spec).toContain(name)
  // Listed once, although two steps have it.
  expect(spec.split('## New components needed')[1]!.trim()).toBe('### ProgressBar\n\n```html\n<p>Step 2 of 3</p>\n```\n\nUsed in step 05, 08.')
  const sections = spec.split('### Step ').slice(1)
  expect(sections).toHaveLength(STEPS.length)
  for (const section of sections) expect(section).toMatch(/Acceptance check:\n\n- \[ \] /)

  // The same operations in a new plan give the same steps.
  const order = await plan.page.locator('.strip button').allInnerTexts()
  expect((await plan.dm('end')).code).toBe(0)
  const copy = join(plan.project, '.sketchover/plans/replayed')
  await mkdir(copy)
  await cp(join(plan.planDir, 'changes.json'), join(copy, 'changes.json'))
  await expect.poll(() => existsSync(join(plan.project, '.sketchover/session.json'))).toBe(false)
  await plan.start('replayed')
  expect(await plan.page.locator('.strip button').allInnerTexts()).toEqual(order)
  expect(await readdir(join(copy, 'steps'))).toEqual(['01', '02', '03', '05', '08', '09'])
  expect(await Promise.all((await readdir(join(copy, 'steps'))).map((step) => readFile(join(copy, 'steps', step, 'dom.html'), 'utf8')))).toEqual(
    await Promise.all((await readdir(join(plan.planDir, 'steps'))).map((step) => readFile(join(plan.planDir, 'steps', step, 'dom.html'), 'utf8'))),
  )
  measure(`${ratios.length} views, at most ${worst(ratios)}; replay identical`)
})

test('C32 plan.html starts with the spec, and the notes cannot run or load anything', async ({ plan, viewer }) => {
  await redesign(plan)
  const notes = join(plan.project, 'notes.md')
  const long = 'word'.repeat(800)
  await writeFile(notes, `## Goal\n\nThree *steps*.\n\n<script>window.ran = 1</script>\n\n<img src="https://example.com/x.png">\n\nSee [the brief](https://example.com/brief).\n\n${long}\n`)
  const { code, stdout } = await plan.dm('save', '--notes', notes)
  expect(code).toBe(0)
  expect(JSON.parse(stdout).files).toEqual([join(plan.planDir, 'plan.html'), join(plan.planDir, 'changes.json')])
  expect(existsSync(join(plan.planDir, 'spec.md'))).toBe(false)

  const html = await readFile(join(plan.planDir, 'plan.html'), 'utf8')
  const [spec, pictures] = html.split('<!-- end of spec -->')
  expect(pictures, 'one marker').toBeDefined()
  expect(html.split('\n')[0]).toMatch(/^<!--.*end of spec.*-->$/)
  // The policy in the head names data: as a source; that is no data URL.
  expect(spec).not.toMatch(/<(img|iframe)[\s>]|data:[\w.+-]+\//i)
  expect(pictures).toMatch(/<iframe[\s>]/)
  expect(pictures).toMatch(/data:[\w.+-]+\//)
  expect(Math.max(...spec!.split('\n').map((line) => line.length))).toBeLessThanOrEqual(1000)
  // Every changed step links its two screenshots.
  const links = [...spec!.matchAll(/<a href="([^"]+)">(original|plan)<\/a>/g)].map(([, href]) => join(plan.planDir, decodeURI(href!)))
  expect(links).toHaveLength(2 * (await readdir(join(plan.planDir, 'steps'))).length)
  for (const file of links) expect(existsSync(file), file).toBe(true)
  expect(links.filter((file) => file.startsWith(plan.flowDir))).toHaveLength(links.length / 2)

  const offline = await viewer.newContext({ offline: true })
  const saved = await offline.newPage()
  const requests: string[] = []
  saved.on('request', (request) => /^(data|about):/.test(request.url()) || requests.push(request.url()))
  const url = pathToFileURL(join(plan.planDir, 'plan.html')).href
  await saved.goto(url)
  const rendered = saved.locator('.spec .notes')
  await expect(rendered.locator('h2')).toHaveText('Goal')
  await expect(rendered.locator('em')).toHaveText('steps')
  await expect(rendered.locator('script, img')).toHaveCount(0)
  await expect(rendered).toContainText('<script>window.ran = 1</script>')
  await expect(rendered).toContainText('<img src="https://example.com/x.png">')
  await expect(rendered.locator('a')).toHaveAttribute('href', 'https://example.com/brief')
  expect(await rendered.innerText()).toContain(long)
  expect(await saved.evaluate(() => 'ran' in window)).toBe(false)
  await saved.waitForLoadState('networkidle')
  expect(requests).toEqual([url])
  await offline.close()
  measure(`${links.length} screenshot links, longest spec line ${Math.max(...spec!.split('\n').map((line) => line.length))} characters`)
})

test('C33 plan names the spec template, and the notes that follow it are in the spec', async ({ plan }) => {
  expect((await plan.dm('end')).code).toBe(0)
  await expect.poll(() => existsSync(join(plan.project, '.sketchover/session.json'))).toBe(false)
  const config = join(plan.project, 'sketchover.config.ts')
  const template = join(plan.project, 'team/spec-template.md')

  await writeFile(config, "export default { spec: { template: 'team/spec-template.md' } }\n")
  const before = await hashOf(plan.project)
  const missing = await plan.dm('plan', 'checkout', '--name', 'another')
  expect(missing.code).not.toBe(0)
  expect(missing.stderr).toContain(template)
  expect(await hashOf(plan.project)).toBe(before)

  await mkdir(join(plan.project, 'team'))
  await writeFile(template, '# Our specs\n\nThe notes have a ## Goal, a ## Rollout and an ## Open questions section.\n')
  expect(await plan.start()).toContain(template)
  const notes = join(plan.project, 'notes.md')
  await writeFile(notes, '## Goal\n\nThree steps.\n\n## Rollout\n\n1. Behind a flag for 10% of carts.\n2. Then everyone.\n\n## Open questions\n\n- None.\n')
  expect((await plan.dm('save', '--notes', notes)).code).toBe(0)
  const spec = await specOf(plan.planDir)
  expect(spec).toContain('Rollout\n\nBehind a flag for 10% of carts.\nThen everyone.')
  expect(spec.indexOf('Rollout')).toBeLessThan(spec.indexOf('## Steps'))
  measure('missing template refused with nothing changed; the template named; Rollout in the spec')
})

test('C16 the server refuses everything else', async ({ plan }) => {
  const { port, pathname } = new URL(plan.base)
  await writeFile(join(plan.project, 'secret.txt'), 'secret')
  await symlink(join(plan.project, 'secret.txt'), join(plan.flowDir, 'assets', 'link.txt'))
  const ask = (path: string, headers: Record<string, string> = {}, method = 'GET', host = '127.0.0.1') =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const sent = request({ host, port, path, method, headers }, (response) => {
        let body = ''
        response.on('data', (data) => (body += data))
        response.on('end', () => resolve({ status: response.statusCode!, body }))
      })
      sent.on('error', reject)
      sent.end(method === 'POST' ? JSON.stringify({ text: 'x', annotations: [] }) : undefined)
    })
  const dom = `${pathname}original/steps/01/dom.html`
  // These are allowed, so a refusal below is about what differs.
  expect((await ask(dom)).status).toBe(200)
  expect((await ask(dom, { Origin: `http://127.0.0.1:${port}` })).status).toBe(200)
  const wrong = `/${'0'.repeat(64)}/`
  const refused: [string, Record<string, string>?, string?][] = [
    ['/'], ['/page.js'], ['/original/steps/01/dom.html'], [wrong], [`${wrong}original/steps/01/dom.html`], [`${wrong}message`, {}, 'POST'],
    [dom, { Origin: 'http://evil.example' }], [dom, { Origin: 'null' }], [`${pathname}message`, { Origin: 'http://evil.example' }, 'POST'],
    [dom, { Host: `evil.example:${port}` }], [dom, { Host: `localhost:${port}` }], [`${pathname}message`, { Host: 'evil.example' }, 'POST'],
    [`${pathname}original/../../../../secret.txt`], [`${pathname}original/..%2f..%2f..%2fsecret.txt`], [`${pathname}original/%2e%2e/%2e%2e/%2e%2e/secret.txt`],
    [`${pathname}plan/..%2f..%2f..%2fsecret.txt`], [`${pathname}original/assets/link.txt`], [`${pathname}original/${encodeURIComponent(join(plan.project, 'secret.txt'))}`],
    [`${pathname}original/..%2fcheckout-2%2fflow.json`], [`${pathname}original/..%2f..%2fsession.json`],
  ]
  await cp(plan.flowDir, `${plan.flowDir}-2`, { recursive: true })
  for (const [path, headers, method] of refused) {
    const { status, body } = await ask(path, headers, method)
    expect.soft([403, 404], `${method ?? 'GET'} ${path} ${JSON.stringify(headers)}`).toContain(status)
    expect.soft(body).toMatch(/^\{"error":"(Refused|Not found)"\}$/)
  }
  await expect(plan.page.locator('.message')).toHaveCount(0)
  const address = Object.values(networkInterfaces()).flat().find((one) => one?.family === 'IPv4' && !one.internal)?.address
  if (address) await expect(ask(dom, {}, 'GET', address)).rejects.toThrow('ECONNREFUSED')
  const file = join(plan.project, '.sketchover/session.json')
  expect((await stat(file)).mode & 0o777).toBe(0o600)
  const second = await plan.dm('plan', 'checkout', '--name', 'other')
  expect(second).toMatchObject({ code: 1, stderr: expect.stringContaining('already open') })
  measure(`${refused.length} requests refused`)
})

test('C17 inserted HTML and agent text never run or load anything', async ({ plan, viewer }) => {
  const hits: string[] = []
  const evil = createServer((request, response) => {
    hits.push(request.url!)
    response.end()
  })
  await new Promise<void>((resolve) => evil.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(evil.address() as AddressInfo).port}/`
  await fetch(`${url}control`)
  expect(hits.splice(0)).toEqual(['/control'])

  const run = (name: string) => `top.pwned='${name}';window.pwned='${name}';fetch('${url}${name}')`
  const html = `<div id="bad" onclick="${run('click')}" onmouseover="${run('over')}" style="background:url(${url}style);width:300px;height:80px">
    <script>${run('script')}</script><img src="${url}img" onerror="${run('error')}"><img src="x" onerror="${run('x')}" srcset="${url}srcset 2x">
    <svg width="20" height="20" onload="${run('svg')}"><script>${run('svgscript')}</script><image href="${url}image"/><use href="${url}use#a"/></svg>
    <iframe src="${url}frame"></iframe><iframe srcdoc="&lt;script&gt;${run('srcdoc')}&lt;/script&gt;"></iframe><object data="${url}object"></object><embed src="${url}embed">
    <video src="${url}video" poster="${url}poster" autoplay></video><link rel="stylesheet" href="${url}link"><style>@import "${url}import"; h1 { color: red }</style>
    <meta http-equiv="refresh" content="0;url=${url}refresh"><form action="${url}form"><button>Send</button></form><a href="javascript:${run('href')}">Go</a> <a href="${url}link">Away</a></div>`
  const text = `</script></style></iframe><img src="${url}text" onerror="${run('text')}"><script>${run('textscript')}</script>`
  const title = await plan.idOf('05', 'h1')
  const reply = await plan.reply(text, [
    { op: 'insert', step: '05', target: title, position: 'after', component: text, html },
    { op: 'setText', step: '05', target: title, text },
  ])
  expect(reply.stderr).toBe('')
  await expect(plan.page.locator('.message p')).toHaveText(text)
  await plan.show('05', 'plan')
  const frame = plan.page.frameLocator('iframe[title=Plan]')
  await expect(frame.locator('h1')).toHaveText(text)
  for (const target of ['#bad', '#bad a >> nth=0', '#bad a >> nth=1', '#bad button']) {
    const box = (await frame.locator(target).boundingBox())!
    await plan.page.mouse.click(box.x + 4, box.y + 4)
  }
  await expect(plan.page.locator('.pending button')).toHaveCount(4)
  await plan.page.getByLabel('Message').fill(text)
  await plan.page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(plan.page.locator('.message')).toHaveCount(2)
  expect((await plan.dm('save', '--notes', join(plan.project, 'ops.json'))).code).toBe(0)

  // With the network on, so that a request would arrive.
  const saved = await viewer.newPage()
  await saved.goto(pathToFileURL(join(plan.planDir, 'plan.html')).href)
  await expect(saved.frameLocator('iframe[title="plan of step 05"]').locator('h1')).toHaveText(text)
  await expect(saved.locator('#step-05 ol').first()).toContainText(text)
  for (const target of ['#bad a >> nth=0', '#bad a >> nth=1', '#bad button']) {
    const box = (await saved.frameLocator('iframe[title="plan of step 05"]').locator(target).boundingBox())!
    await saved.mouse.click(box.x + 2, box.y + 2)
  }
  await saved.waitForLoadState('networkidle')
  for (const page of [plan.page, saved]) {
    for (const frame of page.frames()) expect(await frame.evaluate(() => (window as { pwned?: string }).pwned)).toBeUndefined()
  }
  expect(saved.url()).toMatch(/plan\.html$/)
  expect(hits).toEqual([])
  evil.close()
  measure('0 scripts, 0 requests')
})

test('C18 a killed plan continues where it stopped', async ({ plan }) => {
  const title = await plan.idOf('05', 'h1')
  await sendAnnotations(plan, 'First message')
  await plan.dm('poll')
  await plan.apply({ op: 'setText', step: '05', target: title, text: 'Changed' })
  await sendAnnotations(plan, 'Second message')
  // Handed out, but never answered.
  expect(JSON.parse((await plan.dm('poll')).stdout).messages).toHaveLength(1)
  const { image } = await plan.look('05', 'plan')
  const chat = await plan.page.locator('.chat').innerText()

  await plan.stop()
  await expect(plan.page.locator('.agent')).toContainText('closed')
  expect(existsSync(join(plan.project, '.sketchover/session.json'))).toBe(true)
  await plan.start()
  expect(await plan.page.locator('.chat').innerText()).toBe(chat)
  const after = await plan.look('05', 'plan')
  expect(after.text).toContain('Changed')
  expect(compare(image, after.image)).toBe(0)
  const { messages } = JSON.parse((await plan.dm('poll')).stdout)
  expect(messages.map(({ text }: { text: string }) => text)).toEqual(['Second message'])
  expect(messages[0].annotations).toHaveLength(2)
  // New operations are numbered after the old ones.
  const { changes } = await plan.apply({ op: 'insert', step: '05', target: title, position: 'after', component: 'X', html: '<p>x</p>' })
  expect(changes[0]!.added).toBe('op2-1')
  measure('chat, changes and the unanswered message are back')
})
