// "sketchover listen": records what the extension sends from the user's own Chrome.
import { EventEmitter } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { makeAsset } from '../capture/assets.ts'
import type { Tab, Tabs } from '../capture/tab.ts'
import type { Rect } from '../capture/types.ts'
import { Session } from '../cli/session.ts'
import { bodyOf, send } from '../plan/server.ts'
import { type Commands, EXTENSION_ID, type LoadedFile, PORT, type TabEvent } from './protocol.ts'

const KEEP_ALIVE_MS = 20_000

type DmPage = Window['dmPage']
type Options = {
  cwd: string
  maskInputs?: boolean | undefined
  port?: number
  /** Called with the flow of a recording that was not saved before its tabs closed. */
  unsaved?: (flow: string) => void
}

/** One connection of the extension: from the first recorded tab to the last. */
class Connection implements Tabs {
  private stream: ServerResponse
  private tabs = new Map<number, ExtensionTab>()
  private waiting = new Map<number, { resolve(value: any): void; reject(error: Error): void }>()
  private sent = 0
  private timer: NodeJS.Timeout
  private plans = new Map<number, () => void>()
  readonly gone: Promise<void>

  constructor(stream: ServerResponse, tabs: number[]) {
    this.stream = stream
    for (const id of tabs) this.tab(id)
    this.timer = setInterval(() => stream.write('\n'), KEEP_ALIVE_MS)
    this.gone = new Promise((resolve) => stream.once('close', () => {
      clearInterval(this.timer)
      for (const { reject } of this.waiting.values()) reject(new Error('Chrome closed the connection'))
      for (const id of [...this.tabs.keys(), ...this.plans.keys()]) this.closed(id)
      resolve()
    }))
  }

  tab(id: number) {
    if (!this.tabs.has(id)) this.tabs.set(id, new ExtensionTab(this, id))
    return this.tabs.get(id)!
  }

  closed(id: number) {
    this.tabs.get(id)?.leaves.emit('left')
    this.tabs.delete(id)
    this.plans.get(id)?.()
    this.plans.delete(id)
  }

  ask<K extends keyof Commands>(name: K, command: Commands[K]) {
    if (this.stream.closed) return Promise.reject(new Error('Chrome closed the connection'))
    const id = ++this.sent
    return new Promise<any>((resolve, reject) => {
      this.waiting.set(id, { resolve, reject })
      this.stream.write(`${JSON.stringify({ id, name, ...command })}\n`)
    })
  }

  answered({ id, value, error }: { id: number; value?: unknown; error?: string }) {
    const asked = this.waiting.get(id)
    this.waiting.delete(id)
    if (error === undefined) asked?.resolve(value)
    else asked?.reject(new Error(error))
  }

  all() {
    return [...this.tabs.values()]
  }

  async open(url: string) {
    const tab: number = await this.ask('open', { url })
    const closed = new Promise<void>((resolve) => this.plans.set(tab, resolve))
    return { closed, close: () => this.ask('close', { tab }) }
  }
}

class ExtensionTab implements Tab {
  navigating = false
  successor: Tab | null = null
  leaves = new EventEmitter()
  private connection: Connection
  private tab: number

  constructor(connection: Connection, tab: number) {
    this.connection = connection
    this.tab = tab
  }

  call<K extends keyof DmPage>(method: K, ...args: Parameters<DmPage[K]>) {
    // Chrome never answers for a page that went away.
    let stop = () => {}
    const left = new Promise<never>((_resolve, reject) => (stop = this.onLeave(() => reject(new Error('The page went away')))))
    return Promise.race([this.connection.ask('call', { tab: this.tab, method, args }), left]).finally(stop)
  }

  async screenshots(viewport: { width: number; height: number }, areas: Rect[]) {
    const images: string[] = await this.connection.ask('screenshots', { tab: this.tab, viewport, areas })
    return images.map((image) => Buffer.from(image, 'base64'))
  }

  async files() {
    const loaded = new Map<string, Promise<ReturnType<typeof makeAsset> | null>>()
    const load = (url: string) => {
      if (!loaded.has(url)) loaded.set(url, this.load(url))
      return loaded.get(url)!
    }
    return { load, close: async () => {} }
  }

  private async load(url: string) {
    if (!/^(https?|blob):/.test(url)) return null
    const file: LoadedFile = await this.connection.ask('load', { tab: this.tab, url }).catch(() => null)
    return file && makeAsset(Buffer.from(file.body, 'base64'), file.mime)
  }

  onLeave(left: () => void) {
    this.leaves.on('left', left)
    return () => void this.leaves.off('left', left)
  }
}

export async function listen({ cwd, maskInputs, port = PORT, unsaved }: Options) {
  let current: { connection: Connection; session: Session } | null = null
  let connecting = false
  let ending: Promise<unknown> = Promise.resolve()

  async function connect(request: IncomingMessage, response: ServerResponse) {
    if (current || connecting) return send(response, 409, { error: 'Sketchover is recording in another Chrome profile. Close its recorded tabs first.' })
    connecting = true
    try {
      const connection = new Connection(response, JSON.parse(await bodyOf(request)))
      const session = await Session.create({ cwd, ...(maskInputs === undefined ? {} : { maskInputs }) }, connection)
      current = { connection, session }
      response.writeHead(200).flushHeaders()
      ending = connection.gone.then(async () => {
        current = null
        const flow = await session.end()
        if (flow) unsaved?.(flow)
      })
    } finally {
      connecting = false
    }
  }

  function receive({ connection, session }: NonNullable<typeof current>, event: TabEvent) {
    if (event.type === 'closed') return connection.closed(event.tab)
    const tab = connection.tab(event.tab)
    if (event.type === 'message') {
      const { message } = event
      // The user is back on this tab.
      if (message.type !== 'hover') tab.successor = null
      const received = session.receive(tab, message)
      const answered = message.type === 'hello' ? received.then((state) => tab.call('render', state).catch(() => {})) : received
      void answered.catch(console.error)
    } else if (event.type === 'opened') connection.tab(event.from).successor = tab
    else if (event.type === 'navigated') tab.leaves.emit('left')
    else tab.navigating = event.type === 'navigating'
  }

  const server = createServer(async (request, response) => {
    // Only the extension can send this origin. A web page always sends its own.
    if (request.headers.origin !== `chrome-extension://${EXTENSION_ID}` || request.headers.host !== `127.0.0.1:${port}` || request.method !== 'POST')
      return send(response, 403, { error: 'Refused' })
    try {
      if (request.url === '/connect') return await connect(request, response)
      const body = JSON.parse(await bodyOf(request))
      if (!current) return send(response, 409, { error: 'Not connected' })
      if (request.url === '/result') current.connection.answered(body)
      else if (request.url === '/event') receive(current, body)
      else return send(response, 404, { error: 'Not found' })
      send(response, 200, {})
    } catch (error) {
      send(response, 400, { error: (error as Error).message })
    }
  })
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve))
  return {
    /** Keeps an unsaved recording, like closing its tabs does. */
    async close() {
      server.close()
      server.closeAllConnections()
      await current?.connection.gone
      await ending
    },
  }
}
