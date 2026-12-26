import { appendFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { type BrowserContext, chromium, type Page } from 'playwright'
import { AssetLoader } from '../capture/assets.ts'
import { bundle, type Capture, Capturer, stepLabel, writeStep } from '../capture/capture.ts'
import { PlaywrightTab, type Tab, type Tabs } from '../capture/tab.ts'
import type { BarState, Interaction, Message } from '../capture/types.ts'
import { Plan } from '../plan/plan.ts'
import { PlanServer } from '../plan/server.ts'
import { readConfig } from './config.ts'

type RecordOptions = {
  /** The project whose `.sketchover/` receives the flows. */
  cwd: string
  /** Wins over the config. */
  maskInputs?: boolean
}
export type Options = RecordOptions & { url: string; headless?: boolean; profileDir?: string }

const VIEWPORT = { width: 1440, height: 900 }
const TYPING_PAUSE_MS = 300

type Recording = { dir: string; last?: Capture; viewport?: Capture['viewport']; steps: { step: string; url: string; interaction: Interaction }[] }

export class Session {
  /** The browser that `open` starts. */
  context!: BrowserContext
  private capturer: Capturer
  private options: RecordOptions
  private tabs: Tabs
  private accepted = false
  private state: BarState = { mode: 'idle', status: 'Ready to record', failed: false }
  private recording: Recording | null = null
  /** Steps are captured one at a time, in the order things happened. */
  private queue: Promise<unknown> = Promise.resolve()
  private received = 0
  private typingTimer: NodeJS.Timeout | undefined
  /** What a text field's page looked like before the user moved on. */
  private typingCapture: { tab: Tab; capture: Capture } | null = null
  /** Hover steps that the page has yet to keep or drop. */
  private hovers = new Map<string, (keep: boolean) => void>()
  /** Resolves when the plan opened from the bar has closed. */
  private planClosed: Promise<void> = Promise.resolve()

  private constructor(options: RecordOptions, tabs: Tabs, capturer: Capturer) {
    this.options = options
    this.tabs = tabs
    this.capturer = capturer
  }

  /** Records the given tabs, whose messages go to `receive`. */
  static async create(options: RecordOptions, tabs: Tabs) {
    const { capture } = await readConfig(options.cwd)
    const maskInputs = options.maskInputs ?? capture?.maskInputs ?? true
    await ignoreCaptures(options.cwd)
    return new Session({ ...options, maskInputs }, tabs, await Capturer.create(maskInputs))
  }

  /** Records in a browser of its own. */
  static async open({ url, headless = false, profileDir, ...options }: Options) {
    const { capture } = await readConfig(options.cwd)
    // Outside the project, because it holds login cookies.
    const profile = profileDir ?? join(homedir(), '.sketchover', 'profile')
    const [context, script] = await Promise.all([
      chromium.launchPersistentContext(profile, { headless, viewport: capture?.viewport ?? VIEWPORT }),
      bundle(join(import.meta.dirname, '../panel/inject.ts')),
    ])
    const loader = new AssetLoader(context)
    const tabs = new Map<Page, PlaywrightTab>()
    const add = (page: Page) => {
      tabs.set(page, new PlaywrightTab(page, loader))
      page.once('close', () => tabs.delete(page))
    }
    context.pages().forEach(add)
    context.on('page', add)
    const session = await Session.create(options, {
      all: () => [...tabs.values()],
      open: async (address) => {
        const page = await context.newPage()
        const closed = new Promise((resolve) => page.once('close', resolve))
        await page.goto(address)
        return { closed, close: () => page.close() }
      },
    })
    session.context = context
    // Without a listener, Playwright dismisses the app's alert() and confirm() dialogs by itself.
    context.on('dialog', () => {})
    await context.exposeBinding('dmSend', ({ page, frame }, message: Message) =>
      frame === page.mainFrame() ? session.receive(tabs.get(page)!, message) : undefined,
    )
    await context.addInitScript({ content: script })
    const page = context.pages()[0] ?? (await context.newPage())
    await page.goto(url, { waitUntil: 'domcontentloaded' })
    return session
  }

  /** Resolves when the user closes the browser that `open` started. An unsaved recording is kept. */
  async closed() {
    await new Promise((resolve) => this.context.once('close', resolve))
    return this.end()
  }

  /** Ends the session once its tabs are gone. Returns the flow of an unsaved recording. */
  async end() {
    clearTimeout(this.typingTimer)
    await this.queue
    await this.capturer.close()
    await this.planClosed
    return this.recording?.steps.length ? this.finish('untitled') : null
  }

  async receive(tab: Tab, message: Message) {
    const { mode } = this.state
    if (message.type === 'record' && mode === 'idle') {
      if (this.accepted) this.start(tab)
      else await this.show({ mode: 'consent', status: '' })
    } else if (message.type === 'accept' && mode === 'consent') {
      this.accepted = true
      this.start(tab)
    } else if (message.type === 'cancel' && mode === 'consent') {
      await this.show({ mode: 'idle', status: 'Ready to record' })
    } else if (message.type === 'snap' && mode === 'recording') {
      this.addStep(tab, { kind: 'snap', element: null })
    } else if (message.type === 'undo' && mode === 'recording') {
      this.undoStep()
    } else if (message.type === 'resize' && mode === 'recording') {
      await this.show({ small: !this.state.small })
    } else if (message.type === 'interaction' && mode === 'recording') {
      Object.assign(this.capturer.typed, message.typed)
      this.addStep(tab, message.interaction, message.hover ? this.verdict(tab, message.hover) : undefined)
    } else if (message.type === 'hover') {
      this.hovers.get(message.hover)?.(message.keep)
    } else if (message.type === 'typed' && mode === 'recording') {
      Object.assign(this.capturer.typed, message.typed)
      this.captureTyping(tab)
    } else if (message.type === 'stop' && mode === 'recording') {
      await this.show({ mode: 'naming', status: '' })
    } else if (message.type === 'save' && mode === 'naming') {
      await this.show({ mode: 'saving', status: 'Saving…' })
      await this.queue
      await this.save(message.name, message.plan === true)
    }
    return this.state
  }

  private start(tab: Tab) {
    const id = new Date().toISOString().replace(/\W/g, '')
    this.recording = { dir: join(this.options.cwd, '.sketchover', `recording-${id}`), steps: [] }
    this.state = { mode: 'recording', status: 'Saving the starting state…', failed: false }
    this.addStep(tab, { kind: 'start', element: null })
    void this.show({})
  }

  /** Whether the page keeps a hover step. A page that goes away drops it. */
  private verdict(tab: Tab, hover: string) {
    return new Promise<boolean>((resolve) => {
      const decide = (keep: boolean) => {
        this.hovers.delete(hover)
        stop()
        resolve(keep)
      }
      const stop = tab.onLeave(() => decide(false))
      this.hovers.set(hover, decide)
    })
  }

  /** `keep`, for a hover, says whether to write the step once it is captured. */
  private addStep(tab: Tab, interaction: Interaction, keep?: Promise<boolean>) {
    const since = Date.now()
    const order = ++this.received
    clearTimeout(this.typingTimer)
    const { recording } = this
    if (!recording) return
    this.queue = this.queue.then(async () => {
      const { redact } = this.capturer
      const { element } = interaction
      if (element) Object.assign(element, { name: redact(element.name), text: redact(element.text), selector: redact(element.selector) })
      const label = stepLabel(interaction)
      try {
        const typing = interaction.kind === 'input' && this.typingCapture?.tab === tab ? this.typingCapture.capture : null
        this.typingCapture = null
        // Waiting longer is pointless when the steps before this one took the time.
        let capture = await this.capturer.capture(tab, Math.max(since, Date.now() - 1000)).catch((error) => {
          if (typing) return typing
          throw error
        })
        // The click that left the field has already changed the page; show the field as it was.
        if (typing && this.received !== order) capture = typing
        if (keep && !(await keep)) return
        const { last } = recording
        // The step before it shows the new page already, or the page was only loaded again.
        if (interaction.kind === 'page' && last && (last.doc === capture.doc || (last.url === capture.url && last.title === capture.title))) return
        const step = String(recording.steps.length + 1).padStart(2, '0')
        await writeStep(recording.dir, step, capture, { interaction })
        recording.last = capture
        recording.viewport ??= capture.viewport
        recording.steps.push({ step, url: capture.url, interaction })
        await this.show({ status: `Recorded: ${label} · step ${recording.steps.length}` })
      } catch (error) {
        if (keep && !(await keep)) return
        const reason = (error instanceof Error ? error.message : String(error)).split('\n')[0]!
        await this.show({ status: `Capture failed: ${label}. ${redact(reason)}`, failed: true })
      }
    })
  }

  /** Removes the last step, once the steps before the press are written. The starting state stays. */
  private undoStep() {
    const { steps, dir } = this.recording!
    this.queue = this.queue.then(async () => {
      const last = steps.at(-1)
      if (!last || last.interaction.kind === 'start') return this.show({ status: 'There is no step to undo' })
      try {
        await rm(join(dir, 'steps', last.step), { recursive: true })
        steps.pop()
        await this.show({ status: `Removed: ${stepLabel(last.interaction)} · ${steps.length} left` })
      } catch (error) {
        await this.show({ status: `The step was not removed. ${(error as Error).message}`, failed: true })
      }
    })
  }

  private captureTyping(tab: Tab) {
    this.typingCapture = null
    clearTimeout(this.typingTimer)
    const order = this.received
    this.typingTimer = setTimeout(() => {
      this.queue = this.queue.then(async () => {
        if (this.received !== order) return
        const capture = await this.capturer.capture(tab, Date.now()).catch(() => null)
        if (capture && this.received === order) this.typingCapture = { tab, capture }
      })
    }, TYPING_PAUSE_MS)
  }

  private async save(name: string, plan: boolean) {
    let flow: string | null
    try {
      flow = await this.finish(name)
    } catch (error) {
      return this.show({ mode: 'naming', status: `Saving failed: ${(error as Error).message}`, failed: true })
    }
    if (!flow || !plan) return this.show({ mode: 'idle', status: flow ? `Saved flow "${flow}"` : 'Nothing was recorded' })
    try {
      await this.openPlan(flow)
      await this.show({ mode: 'idle', status: `Saved flow "${flow}". Its plan is open in a new tab: ask your agent to plan it with Sketchover.` })
    } catch (error) {
      await this.show({ mode: 'idle', status: `Saved flow "${flow}". The plan did not open: ${(error as Error).message}`, failed: true })
    }
  }

  /** Opens a plan of the flow in a new tab, as "sketchover plan <flow>" would. The agent joins it with "sketchover poll". */
  private async openPlan(flow: string) {
    const plan = new Plan(this.options.cwd, flow, flow)
    await plan.load()
    const server = new PlanServer(plan, this.options.cwd)
    await server.start()
    // The hash keeps the recording bar out of the plan.
    const opened = await this.tabs.open(`${server.base}#${PLAN_HASH}`).catch(async (error) => {
      await server.close()
      throw error
    })
    this.planClosed = Promise.race([server.ended, opened.closed]).then(async () => {
      await server.close()
      await opened.close().catch(() => {})
    })
  }

  private async finish(name: string) {
    const { dir, steps, viewport } = this.recording!
    if (!steps.length) {
      this.recording = null
      return null
    }
    const flows = join(this.options.cwd, '.sketchover', 'flows')
    const slug = slugOf(name) || 'untitled'
    let flow = slug
    for (let n = 2; existsSync(join(flows, flow)); n++) flow = `${slug}-${n}`
    const summary = {
      name: name.trim() || slug,
      recordedAt: new Date().toISOString(),
      viewport,
      maskInputs: this.options.maskInputs,
      steps,
    }
    await writeFile(join(dir, 'flow.json'), `${JSON.stringify(summary, null, 2)}\n`)
    await mkdir(flows, { recursive: true })
    await rename(dir, join(flows, flow))
    this.recording = null
    return flow
  }

  /** Updates the bar in every open page. A page that is loading asks for the state itself. */
  private async show(change: Partial<BarState>) {
    this.state = { ...this.state, failed: false, ...change }
    await Promise.all(
      this.tabs.all().map((tab) => tab.call('render', this.state).catch(() => {})),
    )
  }
}

/** Marks the plan's tab, which has no recording bar. */
const PLAN_HASH = 'sketchover-plan'

async function ignoreCaptures(cwd: string) {
  const file = join(cwd, '.gitignore')
  const text = existsSync(file) ? await readFile(file, 'utf8') : ''
  if (/^\/?\.sketchover\/?\s*$/m.test(text)) return
  await appendFile(file, `${text && !text.endsWith('\n') ? '\n' : ''}.sketchover/\n`)
}

/** A folder name for a name the user typed. */
export const slugOf = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '')
