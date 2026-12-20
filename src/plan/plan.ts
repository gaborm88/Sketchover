import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright'
import { bundle } from '../capture/capture.ts'
import type { Interaction } from '../capture/types.ts'
import { describeChange } from './changes.ts'
import { planHtml, specMd } from './save.ts'
import type { Annotation, ChatMessage, Operation, PlanState, Replay } from './types.ts'

export type RecordedStep = {
  step: string
  url: string
  title: string
  viewport: { width: number; height: number }
  interaction: Interaction
}

/** A flow, the operations that change it and the chat about them. */
export class Plan {
  readonly name: string
  readonly flow: string
  readonly flowDir: string
  readonly dir: string
  steps: RecordedStep[] = []
  messages: ChatMessage[] = []
  operations: Operation[] = []
  result: Replay = { steps: [], applied: [] }
  private browser!: Browser
  private engine!: Page
  private viewer!: BrowserContext
  private base!: string

  constructor(cwd: string, flow: string, name: string) {
    this.name = name
    this.flow = flow
    this.flowDir = join(cwd, '.designmode', 'flows', flow)
    this.dir = join(cwd, '.designmode', 'plans', name)
  }

  /** Reads the files. Needs no browser, so mistakes in the command show at once. */
  async load() {
    if (!existsSync(join(this.flowDir, 'flow.json'))) throw new Error(`There is no flow "${this.flow}" in .designmode/flows`)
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
  }

  /** `base` is where the server has the files of this plan. */
  async start(base: string) {
    this.base = base
    const [browser, script] = await Promise.all([chromium.launch(), bundle(join(import.meta.dirname, 'operations.ts'))])
    this.browser = browser
    this.viewer = await browser.newContext({ javaScriptEnabled: false })
    this.engine = await browser.newPage()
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

  async addMessage(text: string, annotations: Annotation[]) {
    this.messages.push({ id: this.messages.length + 1, from: 'user', text, annotations, changes: [], answered: false })
    await this.write()
  }

  /** Applies all operations or none, and answers the user's messages up to `answered`. */
  async reply(text: string, operations: Operation[], answered: number) {
    const known = this.operations.length
    const changed = operations.length ? await this.replay([...this.operations, ...operations], known) : []
    const applied = this.result.applied.slice(known)
    for (const message of this.messages) if (message.id <= answered) message.answered = true
    const changes = operations.map((op, i) => describeChange(op, applied[i]!))
    this.messages.push({ id: this.messages.length + 1, from: 'agent', text, annotations: [], changes, answered: true })
    await this.write()
    return {
      changes: applied.map(({ steps, added }, i) => ({ change: changes[i], steps, ...(added && { added }) })),
      screenshots: changed.map((step) => ({ step, path: this.screenshotOf(step) })),
    }
  }

  /** Returns the steps that look different now, with their new files written. */
  private async replay(operations: Operation[], known: number) {
    const sizes = Object.fromEntries(this.steps.map(({ step, viewport }) => [step, viewport]))
    const names = this.steps.map(({ step }) => step)
    const result = await this.engine.evaluate(
      ([sizes, names, operations, known]) => window.dmReplay(sizes, names, operations, known),
      [sizes, names, operations, known] as const,
    )
    if ('error' in result) throw new Error(result.error)
    const before = this.result
    const changed = result.steps.filter(({ step, html }) => html && html !== this.htmlOf(step)).map(({ step }) => step)
    this.result = result
    try {
      for (const step of changed) {
        const dir = join(this.dir, 'steps', step)
        await mkdir(dir, { recursive: true })
        await writeFile(join(dir, 'dom.html'), this.htmlOf(step)!)
        await this.look(step, 'plan', (page) => page.screenshot({ path: join(dir, 'screenshot.png'), animations: 'disabled' }))
      }
    } catch (error) {
      this.result = before
      throw error
    }
    this.operations = operations
    return changed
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
    const files = { 'plan.html': await planHtml(this), 'spec.md': specMd(this, notes) }
    for (const [name, text] of Object.entries(files)) await writeSafely(join(this.dir, name), text)
    return Object.keys(files).map((name) => join(this.dir, name))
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
        return { step, title, detail: reasonFor(interaction), viewport, removed, version }
      }),
    }
  }
}

/** Why the step was recorded. */
export function reasonFor({ kind, element }: Interaction) {
  if (element) return `After ${element.type} "${element.name}"`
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
