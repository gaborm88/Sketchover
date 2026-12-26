// Connects the recorded tabs to "sketchover listen", which holds the recording and tells this worker what to read.
import type { BarState, Message, Rect } from '../capture/types.ts'
import { type Command, type Commands, type LoadedFile, OFFLINE, PORT, type TabEvent } from './protocol.ts'

const RECEIVER = `http://127.0.0.1:${PORT}`
const FETCH_TIMEOUT = 3000
/** Chrome allows two pictures of a tab per second. */
const SCREENSHOT_INTERVAL = 550

/** The tabs being recorded, and those opened to show a plan. */
const tabs = new Set<number>()
const plans = new Set<number>()
/** The sites of the recorded tabs, whose pages get the scripts before their own. */
const sites = new Set<string>()
let mode: BarState['mode'] = 'idle'
let connection: AbortController | null = null
/** Events reach the receiver in the order they happened. */
let events: Promise<unknown> = Promise.resolve()
let registering: Promise<unknown> = Promise.resolve()
let lastScreenshot = 0

chrome.action.onClicked.addListener(({ id, url }) => {
  if (id === undefined) return
  if (!tabs.has(id)) void show(id, url)
  else if (mode === 'idle') {
    void run(id, () => window.dmPage.hide()).catch(() => {})
    forget(id)
  }
})

async function show(tab: number, url?: string) {
  tabs.add(tab)
  await register(url)
  try {
    await inject(tab)
    await chrome.action.setBadgeText({ tabId: tab, text: '' })
  } catch {
    // Chrome's own pages, its web store and other files than web pages.
    forget(tab)
    await chrome.action.setBadgeText({ tabId: tab, text: '✕' })
    await chrome.action.setTitle({ tabId: tab, title: 'Sketchover cannot record this page' })
  }
}

/** Runs the scripts at the start of every page of the recorded sites. In a tab that is not recorded, they stay idle. */
function register(url = '') {
  if (/^https?:/.test(url)) {
    const { protocol, hostname } = new URL(url)
    sites.add(`${protocol}//${hostname}/*`)
  }
  registering = registering.then(async () => {
    const matches = [...sites]
    const registered = await chrome.scripting.getRegisteredContentScripts()
    if (!matches.length) return registered.length ? chrome.scripting.unregisterContentScripts() : undefined
    const common = { matches, runAt: 'document_start', persistAcrossSessions: false } as const
    const scripts: chrome.scripting.RegisteredContentScript[] = [
      { ...common, id: 'bridge', js: ['bridge.js'], world: 'ISOLATED' },
      { ...common, id: 'page', js: ['page.js'], world: 'MAIN' },
    ]
    await (registered.length ? chrome.scripting.updateContentScripts(scripts) : chrome.scripting.registerContentScripts(scripts))
  }).catch(console.error)
  return registering
}

/** For a page that was open already, or that a redirect to a new site led to. */
async function inject(tab: number) {
  const target = { tabId: tab }
  if (!(await run(tab, () => 'dmPage' in window))) await chrome.scripting.executeScript({ target, world: 'MAIN', injectImmediately: true, files: ['page.js'] })
  await chrome.scripting.executeScript({ target, injectImmediately: true, files: ['bridge.js'] })
}

function forget(tab: number) {
  if (!tabs.delete(tab) && !plans.delete(tab)) return
  if (connection) send({ type: 'closed', tab })
  if (tabs.size) return
  sites.clear()
  void register()
  if (!plans.size) void events.then(() => !tabs.size && !plans.size && connection?.abort())
}

chrome.runtime.onMessage.addListener((message: Message, { tab }) => {
  if (tab?.id === undefined) return
  // Chrome stops this worker when nothing is connected, and it forgets its tabs. Only a tab with the bar can ask to record.
  if (message.type === 'record' && !tabs.has(tab.id)) {
    tabs.add(tab.id)
    void register(tab.url)
  }
  if (tabs.has(tab.id)) send({ type: 'message', tab: tab.id, message })
})
chrome.tabs.onRemoved.addListener(forget)

const { webNavigation } = chrome
webNavigation.onCreatedNavigationTarget.addListener(({ sourceTabId, tabId, url }) => {
  if (!tabs.has(sourceTabId)) return
  tabs.add(tabId)
  void register(url)
  // In the background, it leaves the recording where it is.
  void chrome.tabs.get(tabId).then(({ active }) => active && send({ type: 'opened', tab: tabId, from: sourceTabId })).catch(() => {})
})
webNavigation.onBeforeNavigate.addListener(({ tabId, frameId, url }) => {
  if (frameId || !tabs.has(tabId)) return
  send({ type: 'navigating', tab: tabId })
  void register(url)
})
webNavigation.onCommitted.addListener(({ tabId, frameId, url }) => {
  if (frameId || !tabs.has(tabId)) return
  send({ type: 'navigated', tab: tabId })
  void register(url).then(() => inject(tabId)).catch(() => {})
})
for (const event of [webNavigation.onDOMContentLoaded, webNavigation.onCompleted, webNavigation.onErrorOccurred])
  event.addListener(({ tabId, frameId }) => {
    if (!frameId && tabs.has(tabId) && connection) send({ type: 'loaded', tab: tabId })
  })

function send(event: TabEvent) {
  events = events
    .then(async () => {
      if (!connection) await connect()
      await post('event', event)
    })
    .catch((error) => offline(error instanceof Refused ? error.message : undefined))
}

class Refused extends Error {}

async function post(path: string, body: unknown, signal?: AbortSignal) {
  const response = await fetch(`${RECEIVER}/${path}`, { method: 'POST', body: JSON.stringify(body), signal: signal ?? null })
  if (!response.ok) throw new Refused(((await response.json()) as { error: string }).error)
  return response
}

async function connect() {
  const opened = new AbortController()
  const { body } = await post('connect', [...tabs], opened.signal)
  connection = opened
  void follow(body!).catch(() => {}).then(() => {
    if (connection !== opened) return
    connection = null
    plans.clear()
    offline()
  })
}

function offline(status = OFFLINE.status) {
  mode = 'idle'
  for (const tab of tabs) void run(tab, (state) => window.dmPage.render(state), [{ ...OFFLINE, status }]).catch(() => {})
}

/** Carries out the receiver's commands, one per line. */
async function follow(stream: ReadableStream<Uint8Array>) {
  let rest = ''
  for await (const text of stream.pipeThrough(new TextDecoderStream() as ReadableWritablePair<string, Uint8Array>)) {
    const lines = (rest + text).split('\n')
    rest = lines.pop()!
    for (const line of lines) {
      // An empty line comes regularly. Calling Chrome in answer keeps it from stopping this worker.
      if (line) void answer(JSON.parse(line))
      else void chrome.runtime.getPlatformInfo()
    }
  }
}

async function answer(command: Command) {
  const result = await perform(command).then(
    (value) => ({ id: command.id, value }),
    (error) => ({ id: command.id, error: error instanceof Error ? error.message : String(error) }),
  )
  await post('result', result).catch(() => {})
}

async function perform(command: Command): Promise<unknown> {
  if (command.name === 'open') {
    const { id } = await chrome.tabs.create({ url: command.url })
    plans.add(id!)
    return id
  }
  if (command.name === 'close') return plans.has(command.tab) ? chrome.tabs.remove(command.tab) : undefined
  if (!tabs.has(command.tab)) throw new Error('The tab is no longer recorded')
  if (command.name === 'screenshots') return screenshots(command)
  if (command.name === 'load') return load(command)
  const { tab, method, args } = command
  if (method === 'render') mode = (args[0] as BarState).mode
  const result = await run(tab, callPage, [method, args])
  if (!result) throw new Error('The page went away')
  if ('error' in result) throw new Error(result.error)
  return result.value
}

async function screenshots({ tab, viewport, areas }: Commands['screenshots']) {
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, lastScreenshot + SCREENSHOT_INTERVAL - Date.now())))
  const { windowId } = await inFront(tab)
  let url: string
  try {
    await run(tab, stopAnimations, [], 'ISOLATED')
    lastScreenshot = Date.now()
    url = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' })
    // Chrome takes the picture of whichever tab is in front.
    await inFront(tab)
  } finally {
    await run(tab, restartAnimations, [], 'ISOLATED').catch(() => {})
  }
  const bitmap = await createImageBitmap(await (await fetch(url)).blob())
  // One picture pixel per CSS pixel, whatever the zoom and the screen.
  const scale = bitmap.width / viewport.width
  const cut = async ({ x, y, width, height }: Rect) => {
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(width)), Math.max(1, Math.round(height)))
    const context = canvas.getContext('2d')!
    context.imageSmoothingQuality = 'high'
    context.drawImage(bitmap, x * scale, y * scale, width * scale, height * scale, 0, 0, canvas.width, canvas.height)
    return new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer()).toBase64()
  }
  const page = scale === 1 ? url.slice(url.indexOf(',') + 1) : await cut({ x: 0, y: 0, ...viewport })
  return [page, ...(await Promise.all(areas.map(cut)))]
}

async function inFront(tab: number) {
  const found = await chrome.tabs.get(tab)
  if (!found.active) throw new Error('Keep its tab in front until the step is recorded')
  return found
}

/** From the page, which shares its cache with it, when the page may read the file. Otherwise as the extension. */
async function load({ tab, url }: Commands['load']): Promise<LoadedFile> {
  const page = (await chrome.tabs.get(tab)).url
  const own = page && new URL(url).origin === new URL(page).origin
  const file = own ? await run(tab, fetchFile, [url, FETCH_TIMEOUT], 'ISOLATED').catch(() => null) : null
  return file ?? (url.startsWith('blob:') ? null : fetchFile(url, FETCH_TIMEOUT))
}

async function run<Args extends unknown[], Result>(tab: number, func: (...args: Args) => Result, args = [] as unknown as Args, world: 'MAIN' | 'ISOLATED' = 'MAIN') {
  const [injected] = await chrome.scripting.executeScript({ target: { tabId: tab }, world, injectImmediately: true, func, args })
  return injected?.result as Awaited<Result> | null | undefined
}

// The functions below run inside a page, so they use nothing from this file.

async function callPage(method: keyof Window['dmPage'], args: unknown[]): Promise<{ value: unknown } | { error: string }> {
  try {
    return { value: await (window.dmPage[method] as (...args: unknown[]) => unknown)(...args) }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

async function fetchFile(url: string, timeout: number): Promise<LoadedFile> {
  try {
    const response = await fetch(url, { cache: 'force-cache', credentials: 'include', signal: AbortSignal.timeout(timeout) })
    if (!response.ok) return null
    const mime = (response.headers.get('content-type') ?? '').split(';')[0]!
    return { body: new Uint8Array(await response.arrayBuffer()).toBase64(), mime }
  } catch {
    return null
  }
}

/** As Playwright does for its screenshots: animations that end are finished, and endless ones go back to their start. */
function stopAnimations() {
  const roots: (Document | ShadowRoot)[] = [document]
  for (const root of roots) for (const { shadowRoot } of root.querySelectorAll('*')) if (shadowRoot) roots.push(shadowRoot)
  const endless: Animation[] = []
  for (const animation of new Set(roots.flatMap((root) => root.getAnimations()))) {
    if (animation.playState !== 'running' || !animation.playbackRate) continue
    if (Number.isFinite(animation.effect?.getComputedTiming().endTime)) animation.finish()
    else {
      animation.cancel()
      endless.push(animation)
    }
  }
  ;(globalThis as { sketchoverEndless?: Animation[] }).sketchoverEndless = endless
  // The picture is of the last frame drawn, which must be one without the bar. A hidden window draws none.
  return new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    setTimeout(resolve, 500)
  })
}

function restartAnimations() {
  for (const animation of (globalThis as { sketchoverEndless?: Animation[] }).sketchoverEndless ?? []) animation.play()
}
