import { execFileSync } from 'node:child_process'
import { appendFile, cp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import pixelmatch from 'pixelmatch'
import { PNG } from 'pngjs'
import type { Catalog } from '../src/catalog/catalog.ts'
import type { Operation, Rendered, Report } from '../src/plan/types.ts'
import { measure, percent, PIXEL_LIMIT, PROD_URL } from './helpers.ts'
import { catalog, configText, openStory, readCatalogOf, serveStorybook, STORYBOOK_BUILD, test } from './design-helpers.ts'
import { compare, type OpenPlan, pictureOf, run, specOf, STEPS } from './plan-helpers.ts'

test('C20 the catalog lists what the package exports, with its stories and recordings', async ({ project }) => {
  const printed = await catalog(project.dir)
  const found = await readCatalogOf(project.dir)
  // Tooltip has a story, but the package does not export it.
  expect(found.components.map(({ name }) => name).sort()).toEqual(['Button', 'Stepper', 'TextField'])
  for (const component of found.components) expect(component.import, component.name).toBe('@example/ui')
  const stepper = found.components.find(({ name }) => name === 'Stepper')!
  expect(stepper.props.steps).toMatchObject({ type: 'number', required: true })
  expect(stepper.props.variant).toMatchObject({ values: expect.arrayContaining(['default', 'compact']), default: 'default', required: false })
  expect(stepper.props.variant!.values).toHaveLength(2)
  expect(stepper.props.current).toMatchObject({ type: 'number', default: 1 })
  expect(stepper.props.labels).toMatchObject({ type: 'string[]', default: [] })
  expect(stepper.props.numbered).toMatchObject({ type: 'boolean', default: true })
  expect(stepper.props.steps!.description).toBeTruthy()
  const button = found.components.find(({ name }) => name === 'Button')!
  expect(button.props.variant).toMatchObject({ values: expect.arrayContaining(['primary', 'secondary']), default: 'primary' })
  expect(button.props.children).toMatchObject({ required: true })

  const index = JSON.parse(await readFile(join(STORYBOOK_BUILD, 'index.json'), 'utf8'))
  const stories = Object.values(index.entries as Record<string, { id: string; type: string }>).filter(({ id, type }) => type === 'story' && !id.startsWith('tooltip-'))
  const variants = found.components.flatMap(({ variants }) => variants)
  for (const { id } of stories) expect(variants.filter(({ story }) => story === id), id).toHaveLength(1)
  expect(variants.find(({ story }) => story === 'stepper--compact')!.args).toEqual({ steps: 4, current: 2, variant: 'compact' })

  const recorded = (name: string) => found.components.find((component) => component.name === name)!.variants.filter(({ source }) => source === 'recording')
  expect(recorded('TextField').length).toBeGreaterThan(0)
  expect(recorded('Button').length).toBeGreaterThan(0)
  for (const variant of recorded('Button')) expect(variant.args).toBeUndefined()

  const css = await readFile(join(project.dir, 'ui/src/tokens.css'), 'utf8')
  const tokens = Object.fromEntries([...css.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value!.trim()]))
  expect(found.tokens).toEqual(tokens)
  expect(stepper.tokens).toEqual(expect.arrayContaining(['--ui-color-primary', '--ui-space-2']))
  measure(`${found.components.length} components, ${variants.length} variants, ${printed.tokens} tokens`)
})

const changesOf = async (plan: OpenPlan) => JSON.parse(await readFile(join(plan.planDir, 'changes.json'), 'utf8')).operations as (Operation & { rendered?: Rendered })[]

test('C22 each way of resolving a component gives its markup', async ({ designed: plan }) => {
  const title = await plan.idOf('06', 'main > h1')
  const { changes } = await plan.apply(
    // Exactly the args of a story: the catalog's variant.
    { op: 'replace', step: '06', target: title, component: 'Stepper', props: { steps: 4, current: 2, variant: 'compact' } },
    // Other props: rendered by the story.
    { op: 'insert', step: '06', target: 'op1-1', position: 'after', component: 'Stepper', props: { steps: 3, current: 3, labels: ['Cart', 'Details', 'Pay'] } },
    // No props: the recorded variant.
    { op: 'insert', step: '06', target: 'op2-1', position: 'after', component: 'TextField', props: {} },
    // TextField has no story to render other props with.
    { op: 'insert', step: '06', target: 'op3-1', position: 'after', component: 'TextField', props: { label: 'Email' } },
  )
  expect(changes.map(({ added }) => added)).toEqual(['op1-1', 'op2-1', 'op3-1', 'op4-1'])
  expect(changes[1]!.change).toBe('Added <Stepper steps={3} current={3} labels={["Cart","Details","Pay"]} /> after nav "1 2 3 4" in Stepper')
  expect((await changesOf(plan)).map(({ rendered }) => rendered?.how)).toEqual(['variant', 'story', 'variant', 'placeholder'])
  const page = await plan.open('06')
  const placed = (id: string) => page.locator(`[data-dm-id="${id}"]`)
  // Copies carry their computed styles instead of the design system's classes.
  await expect(placed('op1-1')).toHaveAttribute('aria-label', 'Progress')
  await expect(placed('op1-1').locator('li')).toHaveText(['1', '2', '3', '4'])
  await expect(placed('op1-1')).toHaveAttribute('data-dm-props', JSON.stringify({ steps: 4, current: 2, variant: 'compact' }))
  await expect(placed('op2-1').locator('li')).toHaveText(['1Cart', '2Details', '3Pay'])
  await expect(placed('op2-1')).toHaveAttribute('data-dm-component', 'Stepper')
  await expect(placed('op2-1')).toHaveAttribute('data-dm-props', JSON.stringify({ steps: 3, current: 3, labels: ['Cart', 'Details', 'Pay'] }))
  await expect(placed('op3-1').locator('input')).toHaveCount(1)
  await expect(placed('op3-1')).toHaveAttribute('data-dm-component', 'TextField')
  await expect(placed('op4-1')).toHaveText('TextField from @example/ui<TextField label="Email" />')
  for (const el of await page.locator('[data-dm-id^="op"]').all()) await expect(el).not.toHaveAttribute('class')
  // Styles of the story, at the place: the dot of the current step has the primary color.
  const dots = (id: string) =>
    placed(id).locator('li > span:first-child').evaluateAll((all) => all.map((el) => `${getComputedStyle(el).backgroundColor} ${getComputedStyle(el).width}`))
  const [done, next] = ['rgb(37, 99, 235)', 'rgb(255, 255, 255)']
  expect(await dots('op2-1')).toEqual([`${done} 32px`, `${done} 32px`, `${next} 32px`])
  expect(await dots('op1-1')).toEqual([`${done} 22px`, `${next} 22px`, `${next} 22px`, `${next} 22px`])
  await page.close()
  measure('variant, story, recording and placeholder')
})

test('C22 a placed story looks as in Storybook, in a step with other styles', async ({ designed: plan, storybook, viewer }) => {
  const props = { steps: 4, current: 3, labels: ['Cart', 'Delivery', 'Details', 'Pay'], variant: 'compact', numbered: false, title: 'Checkout' }
  await plan.apply({ op: 'insert', step: '06', target: await plan.idOf('06', 'main > h1'), position: 'after', component: 'Stepper', props })
  const page = await plan.open('06')
  const width = (await page.locator('[data-dm-id="op1-1"]').boundingBox())!.width
  const placed = await pictureOf(page, 'op1-1', { x: 100, y: 100 })

  const story = await viewer.newPage()
  await openStory(story, storybook.url, 'stepper--default', props, width)
  await story.locator('#storybook-root > *').evaluate((el) => el.setAttribute('data-dm-id', 'story'))
  const expected = await pictureOf(story, 'story', { x: 100, y: 100 })
  expect(placed.text).toBe(expected.text)
  const pixels = compare(placed.image, expected.image)
  expect(pixels).toBeLessThanOrEqual(PIXEL_LIMIT)

  // Without the styles it was copied with, the same markup looks different.
  const { rendered } = (await changesOf(plan))[0]!
  await plan.apply({ op: 'insert', step: '06', target: 'op1-1', position: 'after', component: 'BareStepper', html: rendered!.html.replace(/ style="[^"]*"/, '') })
  const bare = await plan.open('06')
  await bare.locator('[data-dm-id="op1-1"]').evaluate((el) => el.remove())
  const unstyled = await pictureOf(bare, 'op2-1', { x: 100, y: 100 })
  const control = unstyled.image.width === expected.image.width && unstyled.image.height === expected.image.height ? compare(unstyled.image, expected.image) : 1
  expect(control).toBeGreaterThan(PIXEL_LIMIT)
  measure(`${percent(pixels)} different from Storybook, ${percent(control)} without the computed styles`)
})

test('C22 a block component takes the width of its place', async ({ designed: plan }) => {
  const props = { steps: 3 }
  await plan.apply(
    { op: 'insert', step: '06', target: await plan.idOf('06', 'main > h1'), position: 'after', component: 'Stepper', props },
    { op: 'replace', step: '06', target: await plan.idOf('06', 'form button'), component: 'Stepper', props },
    { op: 'insert', step: '06', target: await plan.idOf('06', 'form'), position: 'after', component: 'Button', props: { children: 'Back', variant: 'secondary' } },
  )
  const page = await plan.open('06')
  const widthOf = (selector: string) => page.locator(selector).evaluate((el) => el.getBoundingClientRect().width)
  const room = await page.locator('main').evaluate((el) => {
    const { paddingLeft, paddingRight } = getComputedStyle(el)
    return el.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight)
  })
  expect(await widthOf('[data-dm-id="op1-1"]')).toBeCloseTo(room, 1)
  const original = await plan.open('06', 'original')
  const button = await original.locator('form button').evaluate((el) => el.getBoundingClientRect().width)
  expect(await widthOf('[data-dm-id="op2-1"]')).toBeCloseTo(button, 1)
  // An inline component keeps its own width.
  expect(await widthOf('[data-dm-id="op3-1"]')).toBeLessThan(room / 2)
  await Promise.all([page.close(), original.close()])
  measure(`${Math.round(room)}px inserted, ${Math.round(button)}px replaced`)
})

test('C22 a bad component, prop or value changes nothing and names the problem', async ({ designed: plan }) => {
  const title = await plan.idOf('06', 'main > h1')
  await plan.apply({ op: 'setText', step: '06', target: title, text: 'Kept' })
  const before = await readFile(join(plan.planDir, 'changes.json'), 'utf8')
  const place = (component: string, props: unknown) => ({ op: 'insert', step: '06', target: title, position: 'after', component, props })
  const bad: [object, RegExp][] = [
    [place('Steper', { steps: 3 }), /Operation 1 \(insert\): there is no component "Steper" in the catalog of @example\/ui; use "html"/],
    [place('Stepper', { steps: 3, colour: 'red' }), /Operation 1 \(insert\): Stepper has no prop "colour"/],
    [place('Stepper', { steps: 3, variant: 'huge' }), /the prop "variant" of Stepper must be one of "compact", "default", not "huge"|the prop "variant" of Stepper must be one of "default", "compact", not "huge"/],
    [place('Stepper', { steps: '3' }), /the prop "steps" of Stepper must be number, not "3"/],
    [place('Stepper', { steps: 3, labels: 'Cart' }), /the prop "labels" of Stepper must be string\[\], not "Cart"/],
    [place('Stepper', { steps: 3, numbered: 'no' }), /the prop "numbered" of Stepper must be boolean/],
    [place('Stepper', {}), /Stepper needs the prop "steps"/],
    [place('Button', { children: { text: 'Go' } }), /the prop "children" of Button must be text/],
    [place('TextField', { onChange: 'x' }), /the prop "onChange" of TextField cannot be set in a plan/],
    [place('Stepper', [3]), /"props" must be an object/],
    [{ op: 'setToken', token: '--ui-nope', value: 'red' }, /Operation 1 \(setToken\): there is no token "--ui-nope"/],
    [{ op: 'setToken', token: '--ui-color-primary', value: 'red;}body{display:none' }, /Operation 1 \(setToken\): "value" must be/],
    [{ op: 'setToken', token: '--ui-color-primary', value: 'var(--ui-nope)' }, /there is no token "--ui-nope"/],
  ]
  for (const [op, reason] of bad) {
    const { code, stderr } = await plan.reply('Nothing', [op] as Operation[])
    expect.soft(code, JSON.stringify(op)).toBe(1)
    expect.soft(stderr, JSON.stringify(op)).toMatch(reason)
  }
  expect(await readFile(join(plan.planDir, 'changes.json'), 'utf8')).toBe(before)
  measure(`${bad.length} bad operations refused`)
})

for (const { name, config, options, masked } of [
  { name: 'the config turns masking off', config: { maskInputs: false }, options: {}, masked: false },
  { name: '--no-mask-inputs wins over the config', config: { maskInputs: true }, options: { maskInputs: false }, masked: false },
  { name: 'the config keeps masking on', config: { maskInputs: true }, options: {}, masked: true },
]) {
  test(`C19 sketchover open uses the config's viewport, and ${name}`, async ({ open }) => {
    const viewport = { width: 1280, height: 760 }
    const text = `export default { capture: ${JSON.stringify({ ...config, viewport })} }\n`
    const recorder = await open(`${PROD_URL}/details.html`, { ...options, config: text })
    const { page } = recorder
    expect(page.viewportSize()).toEqual(viewport)
    await recorder.record()
    await page.getByLabel('Full name').focus()
    await page.keyboard.type('Zyx Quorvath')
    await recorder.button('Snap (Alt+Shift+S)').click()
    await recorder.confirmed('snap')
    const flow = await recorder.save('configured')
    const saved = JSON.parse(await readFile(join(flow, 'flow.json'), 'utf8'))
    expect(saved).toMatchObject({ viewport, maskInputs: masked })
    expect(JSON.parse(await readFile(join(flow, 'steps/02/step.json'), 'utf8')).viewport).toEqual(viewport)
    expect((await readFile(join(flow, 'steps/02/dom.html'), 'utf8')).includes('Quorvath')).toBe(!masked)
    measure(`${name}: ${viewport.width}×${viewport.height}`)
  })
}

test('C19 sketchover list shows flows and plans, and sketchover open uses app.url', async ({ plan }) => {
  await plan.apply({ op: 'removeStep', step: '02' })
  expect((await plan.dm('list')).stdout).toMatch(/^checkout: 9 steps, recorded \d{4}-\d\d-\d\d\n  plan redesign: 1 change\n$/)
  const missing = await plan.dm('open')
  expect(missing.code).toBe(1)
  expect(missing.stderr).toContain('set app.url in sketchover.config.ts')
  // Stops before a browser opens, and shows that the URL came from the config.
  await writeFile(join(plan.project, 'sketchover.config.ts'), "export default { app: { url: 'nowhere' } }\n")
  expect((await plan.dm('open')).stderr).toContain('"nowhere" is not a URL')
  measure('listed, URL from the config')
})

test('C19 sketchover catalog and sketchover validate name the settings they miss', async ({ plan }) => {
  const missing = await run(plan.project, ['catalog']).done
  expect(missing.code).toBe(1)
  expect(missing.stderr).toContain('sketchover catalog needs ds.package, ds.entry, ds.tokens in sketchover.config.ts')
  const validate = await plan.dm('validate')
  expect(validate.code).toBe(1)
  expect(validate.stderr).toContain('sketchover validate needs ds.package, ds.entry, ds.tokens in sketchover.config.ts')
  await writeFile(join(plan.project, 'sketchover.config.ts'), "export default { ds: { package: 'ui', entry: 'src/index.ts' } }\n")
  const one = await run(plan.project, ['catalog']).done
  expect(one.code).toBe(1)
  expect(one.stderr).toContain('sketchover catalog needs ds.tokens in sketchover.config.ts')
  // Without a config, a plan works as before.
  const { changes } = await plan.apply({ op: 'setText', step: '06', target: await plan.idOf('06', 'main > h1'), text: 'Details' })
  expect(changes).toHaveLength(1)
  measure('missing settings named')
})

test('C21 the catalog opens Storybook only when the package or its build changed', async ({ project }) => {
  const build = join(project.dir, 'storybook-build')
  await cp(STORYBOOK_BUILD, build, { recursive: true })
  const storybook = await serveStorybook(build)
  await writeFile(join(project.dir, 'sketchover.config.ts'), configText(storybook.url))
  const opened = async (...args: string[]) => {
    storybook.requests.length = 0
    const printed = await catalog(project.dir, ...args)
    return { printed, requests: [...storybook.requests] }
  }
  const rendered = /^rendered from/
  expect((await opened()).printed.storybook).toMatch(rendered)
  const cached = await opened()
  expect(cached.printed.storybook).toBe('unchanged since the last catalog, not opened')
  expect(cached.requests).toEqual(['/index.json'])

  await appendFile(join(project.dir, 'ui/src/button.css'), '.ui-button { letter-spacing: 0.01em; }\n')
  const changed = await opened()
  expect(changed.printed.storybook).toMatch(rendered)
  expect(changed.requests).toContain('/iframe.html')
  expect((await opened()).requests).toEqual(['/index.json'])
  project.git('commit', '-qam', 'Spacing')
  expect((await opened()).printed.storybook).toMatch(rendered)
  expect((await opened()).requests).toEqual(['/index.json'])

  // A new build of the stories, from a copy outside the package.
  const next = join(project.dir, 'ui-next')
  await cp(join(project.dir, 'ui'), next, { recursive: true })
  await writeFile(join(next, 'src/Wide.stories.tsx'), `import type { Meta, StoryObj } from '@storybook/react-vite'
import { Button } from './Button.tsx'
export default { component: Button, title: 'Button' } satisfies Meta<typeof Button>
export const Wide: StoryObj<typeof Button> = { args: { children: 'Pay', wide: true } }
`)
  execFileSync('npx', ['storybook', 'build', '--quiet', '--output-dir', build], { cwd: next, env: { ...process.env, STORYBOOK_DISABLE_TELEMETRY: '1' }, stdio: 'ignore' })
  const rebuilt = await opened()
  expect(rebuilt.printed.storybook).toMatch(rendered)
  const button = (await readCatalogOf(project.dir)).components.find(({ name }) => name === 'Button')!
  expect(button.variants.filter(({ source }) => source === 'storybook').map(({ story }) => story)).toEqual(['button--primary', 'button--secondary', 'button--wide'])
  expect((await opened()).requests).toEqual(['/index.json'])
  const forced = await opened('--rebuild')
  expect(forced.printed.storybook).toMatch(rendered)
  expect(forced.requests).toContain('/iframe.html')

  const before = await readCatalogOf(project.dir)
  const stories = (found: Catalog) => found.components.flatMap(({ variants }) => variants.filter(({ source }) => source === 'storybook'))
  await storybook.stop()
  const unreachable = await catalog(project.dir)
  expect(unreachable.storybook).toBe(`Storybook at ${storybook.url} is unreachable: kept ${stories(before).length} variants from the last catalog`)
  expect(stories(await readCatalogOf(project.dir))).toEqual(stories(before))
  await rm(join(project.dir, '.sketchover/catalog.json'))
  const none = await catalog(project.dir)
  expect(none.storybook).toBe(`Storybook at ${storybook.url} is unreachable: built without it`)
  const without = await readCatalogOf(project.dir)
  expect(stories(without)).toEqual([])
  expect(without.components.map(({ name }) => name).sort()).toEqual(['Button', 'Stepper', 'TextField'])
  measure(`cached run requested only index.json; ${stories(before).length} variants kept while unreachable`)
})

test('C23 setProps renders again, and only a placed component has props', async ({ designed: plan }) => {
  const title = await plan.idOf('06', 'main > h1')
  await plan.apply({ op: 'insert', step: '06', target: title, position: 'after', component: 'Stepper', props: { steps: 3, labels: ['Cart', 'Details', 'Pay'] } })
  const { changes } = await plan.apply({ op: 'setProps', step: '06', target: 'op1-1', props: { variant: 'compact', current: 2 } })
  expect(changes[0]!.added).toBe('op2-1')
  const page = await plan.open('06')
  const placed = page.locator('[data-dm-id="op2-1"]')
  await expect(page.locator('[data-dm-id="op1-1"]')).toHaveCount(0)
  await expect(placed).toHaveAttribute('data-dm-props', JSON.stringify({ steps: 3, labels: ['Cart', 'Details', 'Pay'], variant: 'compact', current: 2 }))
  // The compact variant leaves out the labels.
  await expect(placed.locator('li')).toHaveText(['1', '2', '3'])
  expect(await placed.locator('li > span:first-child').evaluateAll((all) => all.map((el) => getComputedStyle(el).width))).toEqual(['22px', '22px', '22px'])
  await page.close()

  const field = await plan.idOf('06', '[data-dm-component="TextField"]')
  const recorded = await plan.reply('No', [{ op: 'setProps', step: '06', target: field, props: { label: 'Name' } }])
  expect(recorded.code).toBe(1)
  expect(recorded.stderr).toMatch(/Operation 1 \(setProps\): <label> ".*" was recorded, not placed from a component; use "replace" with "component" and all its "props"/)
  const bad = await plan.reply('No', [{ op: 'setProps', step: '06', target: 'op2-1', props: { variant: 'huge' } }])
  expect(bad.stderr).toMatch(/the prop "variant" of Stepper must be one of/)
  measure('re-rendered with merged props; recorded element refused')
})

test('C23 setToken changes the token on every step and nothing else', async ({ designed: plan }) => {
  const befores = new Map<string, PNG>()
  for (const step of STEPS) befores.set(step, (await plan.look(step, 'plan')).image)
  const { changes } = await plan.apply({ op: 'setToken', token: '--ui-color-primary', value: 'var(--ui-color-blue-700)' })
  expect(changes[0]).toMatchObject({ change: 'Set the token --ui-color-primary to var(--ui-color-blue-700), in every step', steps: STEPS })
  const changed: string[] = []
  for (const step of STEPS) {
    const page = await plan.open(step)
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ui-color-primary').trim())).toMatch(/^(#1d4ed8|)$/)
    const css = await readFile(join(plan.flowDir, 'steps', step, 'styles.css'), 'utf8')
    const uses = css.includes('var(--ui-color-primary)')
    if (uses) {
      expect(await page.locator('form button').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(29, 78, 216)')
      expect(await page.locator('main > h1').evaluate((el) => getComputedStyle(el).color)).toBe('rgb(45, 38, 32)')
      changed.push(step)
    }
    await page.close()
    const [after, before] = [(await plan.look(step, 'plan')).image, befores.get(step)!]
    // Exact: blue 600 and 700 are alike enough for compare().
    const pixels = pixelmatch(after.data, before.data, undefined, before.width, before.height, { threshold: 0 })
    if (uses) expect.soft(pixels, `step ${step}`).toBeGreaterThan(0)
    else expect.soft(pixels, `step ${step}`).toBe(0)
  }
  expect(changed).toEqual(expect.arrayContaining(['06', '07']))
  measure(`token set in ${STEPS.length} steps; only steps ${changed.join(', ')} look different`)
})

test('C24 validation finds what is not in the design system', async ({ designed: plan }) => {
  const title = await plan.idOf('06', 'main > h1')
  const style = 'color:#2563eb;padding:16px;border-radius:8px;font-size:13px;margin-top:7px;background-color:#2563ea'
  await plan.apply(
    { op: 'insert', step: '06', target: title, position: 'after', component: 'PromoCard', html: `<div class="ui-button nope-class" style="${style}">Free returns</div>` },
    { op: 'insert', step: '06', target: title, position: 'after', component: 'Stepper', props: { steps: 3, variant: 'compact' } },
    { op: 'insert', step: '06', target: title, position: 'after', component: 'TextField', props: { label: 'Email' } },
    { op: 'insert', step: '06', target: title, position: 'after', component: 'Button', props: { children: 'Go' } },
  )
  // The catalog changes after the components were placed.
  const file = join(plan.project, '.sketchover/catalog.json')
  const found = await readCatalogOf(plan.project)
  found.components.find(({ name }) => name === 'Stepper')!.props.variant!.values = ['default']
  delete found.components.find(({ name }) => name === 'TextField')!.props.label
  found.components.find(({ name }) => name === 'Button')!.name = 'Knopf'
  await writeFile(file, JSON.stringify(found))

  const { code, stdout } = await plan.dm('validate')
  expect(code).toBe(1)
  const report = JSON.parse(stdout) as Report
  expect(report.ok).toBe(false)
  const messages = report.problems.map(({ message }) => message)
  expect(report.problems.every(({ step }) => step === '06')).toBe(true)
  const expected = [
    /^the class "nope-class" is in no stylesheet of step 06$/,
    /^the color #2563eb in "color:#2563eb" is a literal; use var\(--ui-color-blue-600\) or var\(--ui-color-primary\)/,
    /^the spacing 16px in "padding:16px" is a literal; use var\(--ui-space-4\), which has that value$/,
    /^the radius 8px in "border-radius:8px" is a literal; use var\(--ui-radius-2\), which has that value$/,
    /^the font size 13px in "font-size:13px" is a literal; use var\(--ui-font-size-1\), which has that value$/,
    /^the spacing 7px in "margin-top:7px" is a literal, and no token has that value$/,
    /^the prop "variant" of Stepper must be one of "default", not "compact"$/,
    /^TextField has no prop "label"/,
    /^there is no component "Button" in the catalog/,
  ]
  for (const pattern of expected) expect(messages.filter((message) => pattern.test(message)), String(pattern)).toHaveLength(1)
  // Negative control: one digit off is no token's value.
  expect(messages.filter((message) => message.includes('#2563ea'))).toEqual(['the color #2563ea in "background-color:#2563ea" is a literal, and no token has that value'])
  expect(messages).toHaveLength(expected.length + 1)
  expect(report.problems.find(({ message }) => message.includes('nope-class'))).toMatchObject({ operation: 1, element: 'op1-1' })
  expect(report.newComponents).toEqual([{ component: 'PromoCard', operation: 1, steps: ['06'] }])

  const panel = plan.page.locator('.check')
  await expect(panel.locator('h2')).toHaveText(`Design system check: ${messages.length} problems`)
  await expect(panel).toContainText('the class "nope-class" is in no stylesheet of step 06')
  await expect(panel).toContainText('New component PromoCard, in steps 06')
  measure(`${messages.length} problems found, the similar color not named`)
})

test('C24 a clean plan passes, and new components are listed', async ({ designed: plan }) => {
  const title = await plan.idOf('06', 'main > h1')
  await plan.apply(
    { op: 'replace', step: '06', target: title, component: 'Stepper', props: { steps: 3, current: 2 } },
    { op: 'insert', step: '06', target: 'op1-1', position: 'after', component: 'Note', html: '<p class="ui-button" style="color:var(--ui-color-primary);padding:var(--ui-space-2) 0;margin:0">Free returns</p>' },
    { op: 'setText', step: '04', target: await plan.idOf('04', 'main > h1'), text: 'Delivery' },
  )
  const { code, stdout } = await plan.dm('validate')
  expect(code).toBe(0)
  expect(JSON.parse(stdout)).toEqual({ ok: true, problems: [], newComponents: [{ component: 'Note', operation: 2, steps: ['06'] }] })
  await expect(plan.page.locator('.check h2')).toHaveText('Design system check passed')
  measure('clean plan passes')
})

test('C24 tokens in html work in a step without the design system, and a token change still wins', async ({ designed: plan }) => {
  const title = await plan.idOf('04', 'main > h1')
  const styleOf = async () => {
    const page = await plan.open('04')
    const style = await page.locator('[data-dm-id="op1-1"]').evaluate((el) => `${getComputedStyle(el).color} ${getComputedStyle(el).paddingTop}`)
    await page.close()
    return style
  }
  const original = await plan.open('04', 'original')
  expect(await original.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ui-color-primary'))).toBe('')
  await original.close()
  await plan.apply({ op: 'insert', step: '04', target: title, position: 'after', component: 'Note', html: '<p style="color:var(--ui-color-primary);padding:var(--ui-space-2) 0">Free returns</p>' })
  expect(await styleOf()).toBe('rgb(37, 99, 235) 8px')
  await plan.apply({ op: 'setToken', token: '--ui-color-primary', value: 'var(--ui-color-blue-700)' })
  expect(await styleOf()).toBe('rgb(29, 78, 216) 8px')
  expect((await plan.dm('validate')).code).toBe(0)
})

test('C25 spec.md shows placed components, imports, token changes and the check', async ({ designed: plan }) => {
  const field = await plan.idOf('06', '[data-dm-component="TextField"]')
  await plan.apply(
    { op: 'replace', step: '06', target: await plan.idOf('06', 'main > h1'), component: 'Stepper', props: { steps: 3, current: 2, labels: ['Cart', 'Details', 'Pay'] } },
    { op: 'replace', step: '06', target: field, component: 'TextField', props: { label: 'Email' } },
    { op: 'setToken', token: '--ui-color-primary', value: 'var(--ui-color-blue-700)' },
    { op: 'insert', step: '06', target: 'op1-1', position: 'after', component: 'PromoCard', html: '<p style="color:#123456">Free returns</p>' },
  )
  const { code } = await plan.dm('save')
  expect(code).toBe(0)
  const spec = await specOf(plan.planDir)
  expect(spec).toContain('Components placed:\n\n- `<Stepper steps={3} current={2} labels={["Cart","Details","Pay"]} />` from `@example/ui`, rendered by its story\n- `<TextField label="Email" />` from `@example/ui`, shown as a placeholder: it has no story')
  expect(spec).toMatch(/Components involved: .*TextField from `@example\/ui`/)
  expect(spec).toContain('## Design system changes\n\n- `--ui-color-primary`: `var(--ui-color-blue-600)` becomes `var(--ui-color-blue-700)`, in every step')
  expect(spec).toContain('## Design system check\n\nFailed, with 1 problem:\n\n- operation 4, step 06, op4-1: the color #123456 in "color:#123456" is a literal, and no token has that value')
  expect(spec).toContain('New components, which the design system does not have:\n\n- PromoCard, in steps 06')
  expect(spec).toContain('## New components needed\n\n### PromoCard')
  measure('JSX with imports, involved imports, 1 token change, the report')
})

test('C26 replay, plan.html and resume need no Storybook', async ({ designed: plan, storybook }) => {
  await plan.apply({ op: 'insert', step: '06', target: await plan.idOf('06', 'main > h1'), position: 'after', component: 'Stepper', props: { steps: 3, current: 3 } })
  const placed = async () => {
    const page = await plan.open('06')
    const html = await page.locator('[data-dm-id="op1-1"]').evaluate((el) => el.outerHTML + [...document.querySelectorAll('style')].map((style) => style.textContent).join(''))
    await page.close()
    return html
  }
  const before = { image: (await plan.look('06', 'plan')).image, html: await placed() }
  await storybook.stop()
  storybook.requests.length = 0
  await plan.stop()
  await plan.start()
  expect(await placed()).toBe(before.html)
  // The recorded select's text is drawn a little differently by each browser.
  expect(compare((await plan.look('06', 'plan')).image, before.image)).toBeLessThan(PIXEL_LIMIT)
  await plan.apply({ op: 'setText', step: '04', target: await plan.idOf('04', 'main > h1'), text: 'Delivery' })
  expect((await plan.dm('validate')).code).toBe(0)
  const saved = await plan.dm('save')
  expect(saved.code).toBe(0)
  expect(await readFile(join(plan.planDir, 'plan.html'), 'utf8')).toContain('Progress')
  // It was stopped: other props need it, and say so.
  const offline = await plan.reply('No', [{ op: 'setProps', step: '06', target: 'op1-1', props: { current: 1 } }])
  expect(offline.stderr).toMatch(/Storybook at .* is unreachable/)
  measure('resumed, replayed and saved with Storybook stopped')
})
