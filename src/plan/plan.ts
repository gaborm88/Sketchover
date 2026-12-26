import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright'
import { bundle, stepLabel } from '../capture/capture.ts'
import type { Interaction } from '../capture/types.ts'
import { type Catalog, checkProps, checkToken, readCatalog, resolve, storyPage } from '../catalog/catalog.ts'
import { CONFIG_FILE, type Config, dsOf, readConfig } from '../cli/config.ts'
import { slugOf } from '../cli/session.ts'
import { describeChange } from './changes.ts'
import { planHtml } from './save.ts'
import type { Annotation, Applied, ChatMessage, Operation, Place, PlanState, Problem, Replay, Report } from './types.ts'

export type RecordedStep = {
  step: string
  url: string
  title: string
  viewport: { width: number; height: number }
  interaction: Interaction
}

/** A flow, the operations that change it and the chat about them. */
export class Plan {
  name: string
  readonly flow: string
  readonly flowDir: string
  dir: string
  steps: RecordedStep[] = []
  messages: ChatMessage[] = []
  operations: Operation[] = []
  result: Replay = { steps: [], applied: [] }
  private revisions = new Map<string, number>()
  /** The last design system check. */
  check: Report | null = null
  private config: Config = {}
  /** The project's spec template, if it has one. */
  template: string | null = null
  private cwd: string
  private storybook: Promise<Page> | null = null
  private browser!: Browser
  private engine!: Page
  private viewer!: BrowserContext
  private base!: string

  constructor(cwd: string, flow: string, name: string) {
    this.name = name
    this.flow = flow
    this.cwd = cwd
    this.flowDir = join(cwd, '.sketchover', 'flows', flow)
    this.dir = join(cwd, '.sketchover', 'plans', name)
  }

  /** Reads the files. Needs no browser, so mistakes in the command show at once. */
  async load() {
    if (!existsSync(join(this.flowDir, 'flow.json'))) throw new Error(`There is no flow "${this.flow}" in .sketchover/flows`)
    const flow = await readJson(join(this.flowDir, 'flow.json'))
    this.steps = await Promise.all(flow.steps.map(({ step }: RecordedStep) => readJson(join(this.flowDir, 'steps', step, 'step.json'))))
    const changes = join(this.dir, 'changes.json')
    const chat = join(this.dir, 'chat.json')
    if (existsSync(changes)) {
      const saved = await readJson(changes)
      if (saved.flow !== this.flow) throw new Error(`The plan "${this.name}" belongs to the flow "${saved.flow}". Choose another --name.`)
      this.operations = saved.operations
    }
    if (existsSync(chat)) this.messages = await readJson(chat)
    this.config = await readConfig(this.cwd)
    const template = this.config.spec?.template
    if (template) this.template = join(this.cwd, template)
    if (this.template && !existsSync(this.template)) throw new Error(`There is no spec template ${this.template}, which ${CONFIG_FILE} names`)
  }

  /** The design system's catalog, as "sketchover catalog" left it. */
  async catalog(command = 'A component source'): Promise<Catalog> {
    dsOf(this.config, command)
    const catalog = await readCatalog(this.cwd)
    if (!catalog) throw new Error('There is no catalog of the design system yet. Run "sketchover catalog".')
    return catalog
  }

  /** `base` is where the server has the files of this plan. */
  async start(base: string) {
    this.base = base
    const [browser, script] = await Promise.all([chromium.launch(), bundle(join(import.meta.dirname, 'operations.ts'))])
    this.browser = browser
    this.viewer = await browser.newContext({ javaScriptEnabled: false })
    this.engine = await browser.newPage()
    // Rendering a story happens here, in "sketchover reply"; what it gives is kept in changes.json.
    await this.engine.exposeFunction('dmRender', async (component: string, props: Record<string, unknown>, width: number) =>
      resolve(await this.catalog(), component, props, width, () => (this.storybook ??= storyPage(browser))),
    )
    await this.engine.goto(`${base}blank`)
    await this.engine.evaluate(script)
    await this.replay(this.operations, 0)
    await this.write()
  }

  close() {
    return this.browser.close()
  }

  htmlOf(step: string) {
    return this.result.steps.find((other) => other.step === step)?.html
  }

  screenshotOf(step: string) {
    return this.htmlOf(step) ? join(this.dir, 'steps', step, 'screenshot.png') : join(this.flowDir, 'steps', step, 'screenshot.png')
  }

  stepFiles({ step, title }: RecordedStep) {
    const recorded = join(this.flowDir, 'steps', step)
    const changed = this.htmlOf(step) ? join(this.dir, 'steps', step) : null
    return {
      step,
      title,
      removed: this.result.steps.some((other) => other.step === step && other.removed),
      original: { dom: join(recorded, 'dom.html'), styles: join(recorded, 'styles.css'), screenshot: join(recorded, 'screenshot.png') },
      plan: changed && { dom: join(changed, 'dom.html'), screenshot: join(changed, 'screenshot.png') },
    }
  }

  /** Renames the plan and moves its folder. */
  async rename(name: string) {
    const slug = slugOf(name)
    if (!slug) throw new Error('A plan needs a name with letters or digits')
    if (slug === this.name) return
    const dir = join(this.cwd, '.sketchover', 'plans', slug)
    if (existsSync(dir)) throw new Error(`There is already a plan "${slug}"`)
    await rename(this.dir, dir)
    this.name = slug
    this.dir = dir
  }

  /** Renames a step in its flow, so that every plan of the flow shows the new name. */
  async renameStep(step: string, title: string) {
    const recorded = this.steps.find((other) => other.step === step)
    if (!recorded) throw new Error(`There is no step ${step}`)
    if (!title.trim()) throw new Error('A step needs a name')
    const file = join(this.flowDir, 'steps', step, 'step.json')
    await writeSafely(file, toJson({ ...(await readJson(file)), title: title.trim() }))
    recorded.title = title.trim()
  }

  /** Removes a step from the plan, as the user asked in the panel. The agent hears of it as a message. */
  async removeStep(step: string) {
    const op: Operation = { op: 'removeStep', step }
    const known = this.operations.length
    await this.replay([...this.operations, op], known)
    const applied = this.result.applied[known]!
    const [changes, places] = [[describeChange(op, applied)], [placeOf(op, applied)]]
    this.messages.push({ id: this.messages.length + 1, from: 'user', text: `I removed step ${step}.`, annotations: [], changes, places, answered: false })
    await this.write()
  }

  /**
   * Takes back the changes of the last message that has any. The user names that message, because the agent may have
   * changed more in the meantime.
   */
  async undo(from: ChatMessage['from'], id?: number) {
    const last = this.messages.findLast(({ changes, undone }) => changes.length && !undone)
    if (!last) throw new Error('There is no change to undo')
    if (id !== undefined && id !== last.id) throw new Error('The plan has changed since. Undo the last change first.')
    const kept = this.operations.slice(0, -last.changes.length)
    const changed = await this.replay(kept, kept.length)
    last.undone = true
    const text = `I took back: ${last.changes.join('; ')}`
    this.messages.push({ id: this.messages.length + 1, from, text, annotations: [], changes: [], answered: from === 'agent' })
    await this.write()
    return { undone: last.changes, screenshots: changed.map((step) => ({ step, path: this.screenshotOf(step) })) }
  }

  async addMessage(text: string, annotations: Annotation[]) {
    this.messages.push({ id: this.messages.length + 1, from: 'user', text, annotations, changes: [], answered: false })
    await this.write()
  }

  /** Applies all operations or none, and answers the user's messages up to `answered`. */
  async reply(text: string, operations: Operation[], answered: number) {
    const known = this.operations.length
    if (!Array.isArray(operations)) throw new Error('The operations must be a list')
    // What a component became is for the plan to find out.
    operations = operations.map((op) => {
      const { rendered, ...rest } = op as Operation & { rendered?: unknown }
      return rest as Operation
    })
    for (const [i, op] of operations.entries()) {
      if (op?.op !== 'setToken') continue
      try {
        checkToken(await this.catalog(), op.token, op.value)
      } catch (error) {
        throw new Error(`Operation ${i + 1} (setToken): ${(error as Error).message}`)
      }
    }
    const changed = operations.length ? await this.replay([...this.operations, ...operations], known) : []
    const applied = this.result.applied.slice(known)
    for (const message of this.messages) if (message.id <= answered) message.answered = true
    const changes = operations.map((op, i) => describeChange(op, applied[i]!))
    const places = operations.map((op, i) => placeOf(op, applied[i]!))
    this.messages.push({ id: this.messages.length + 1, from: 'agent', text, annotations: [], changes, places, answered: true })
    await this.write()
    return {
      changes: applied.map(({ steps, added }, i) => ({ change: changes[i], steps, ...(added && { added }) })),
      screenshots: changed.map((step) => ({ step, path: this.screenshotOf(step) })),
    }
  }

  private async run(operations: Operation[], known: number, tokens: Record<string, string> | null = null) {
    const sizes = Object.fromEntries(this.steps.map(({ step, viewport }) => [step, viewport]))
    const names = this.steps.map(({ step }) => step)
    const result = await this.engine.evaluate(
      ([sizes, names, operations, known, tokens]) => window.dmReplay(sizes, names, operations, known, tokens),
      [sizes, names, operations, known, tokens] as const,
    )
    if ('error' in result) throw new Error(result.error)
    return result
  }

  /** Returns the steps that look different now, with their new files written. */
  private async replay(operations: Operation[], known: number) {
    const tokens = this.config.ds ? ((await readCatalog(this.cwd))?.tokens ?? null) : null
    const result = await this.run(operations, known, tokens)
    const before = this.result
    const changed = result.steps.filter(({ step, html }) => html !== (this.htmlOf(step) ?? null)).map(({ step }) => step)
    this.result = result
    try {
      for (const step of changed) {
        if (!this.htmlOf(step)) continue
        const dir = join(this.dir, 'steps', step)
        await mkdir(dir, { recursive: true })
        await writeFile(join(dir, 'dom.html'), this.htmlOf(step)!)
        await this.look(step, 'plan', (page) => page.screenshot({ path: join(dir, 'screenshot.png'), animations: 'disabled' }))
      }
    } catch (error) {
      this.result = before
      throw error
    }
    for (const step of changed) {
      this.revisions.set(step, (this.revisions.get(step) ?? 0) + 1)
      // Undone: the step looks as recorded again.
      if (!this.htmlOf(step)) await rm(join(this.dir, 'steps', step), { recursive: true, force: true })
    }
    this.operations = operations.map((op, i) => {
      const { rendered } = result.applied[i]!
      return rendered ? { ...op, rendered } : op
    })
    return changed
  }

  /** Checks the plan against the design system. */
  async validate(): Promise<Report> {
    const catalog = await this.catalog('sketchover validate')
    const { steps, report } = await this.run(this.operations, this.operations.length, catalog.tokens)
    const problems: Problem[] = [...report!.problems]
    const seen = new Set<string>()
    for (const { step, placed } of steps)
      for (const { id, component, props } of placed) {
        try {
          checkProps(catalog, component, props)
        } catch (error) {
          const message = (error as Error).message
          const operation = Number(/^op(\d+)-/.exec(id)?.[1])
          if (!seen.has(`${operation} ${message}`)) problems.push({ operation, step, element: id, message })
          seen.add(`${operation} ${message}`)
        }
      }
    this.check = { ok: !problems.length, problems, newComponents: report!.newComponents }
    return this.check
  }

  /** Opens a step at its recorded size. */
  async look<T>(step: string, view: 'original' | 'plan', use: (page: Page) => Promise<T>) {
    const page = await this.viewer.newPage()
    try {
      await page.setViewportSize(this.steps.find((other) => other.step === step)!.viewport)
      await page.goto(`${this.base}${view}/steps/${step}/dom.html`)
      // Fonts are only requested by a layout, which may come after the load event.
      await page.evaluate(async () => {
        document.body.getBoundingClientRect()
        await document.fonts.ready
      })
      return await use(page)
    } finally {
      await page.close()
    }
  }

  private async write() {
    await writeSafely(join(this.dir, 'changes.json'), toJson({ flow: this.flow, operations: this.operations }))
    await writeSafely(join(this.dir, 'chat.json'), toJson(this.messages))
  }

  async save(notes: string) {
    // Without a design system, there is nothing to check against.
    await this.validate().catch(() => (this.check = null))
    const catalog = await this.catalog().catch(() => null)
    await writeSafely(join(this.dir, 'plan.html'), await planHtml(this, notes, catalog))
    return [join(this.dir, 'plan.html'), join(this.dir, 'changes.json')]
  }

  state(agent: PlanState['agent']): PlanState {
    return {
      plan: this.name,
      flow: this.flow,
      agent,
      messages: this.messages,
      steps: this.result.steps.map(({ step, removed }) => {
        const { title, viewport, interaction } = this.steps.find((other) => other.step === step)!
        const version = this.result.applied.filter(({ steps }) => steps.includes(step)).length
        return { step, title, detail: reasonFor(interaction), viewport, removed, version, revision: this.revisions.get(step) ?? 0 }
      }),
      check: this.check,
    }
  }
}

const placeOf = (op: Operation, { target, added }: Applied): Place | null =>
  'step' in op ? { step: op.step, element: added ?? target?.id ?? null } : null

/** Why the step was recorded. */
export function reasonFor(interaction: Interaction) {
  const { kind, element } = interaction
  if (kind === 'snap') return element ? `Snapshot over ${element.type} "${element.name}"` : 'Snapshot'
  if (element) return `After ${stepLabel(interaction)}`
  if (kind === 'page') return 'After the page opened'
  return kind === 'start' ? 'Start of the flow' : 'Snapshot'
}

const toJson = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`
const readJson = async (file: string) => JSON.parse(await readFile(file, 'utf8'))

/** A crash leaves either the old file or the new one. */
async function writeSafely(file: string, text: string) {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(`${file}.new`, text)
  await rename(`${file}.new`, file)
}
