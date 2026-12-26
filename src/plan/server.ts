import { randomBytes } from 'node:crypto'
import { readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join, sep } from 'node:path'
import { mimeOf } from '../capture/assets.ts'
import { bundle } from '../capture/capture.ts'
import type { Plan } from './plan.ts'
import type { PlanState } from './types.ts'

// Recorded and inserted content loads nothing from elsewhere and runs nothing.
const STEP_POLICY = "default-src 'none'; img-src 'self' data:; media-src 'self' data:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; form-action 'none'"
const PAGE_POLICY = "default-src 'none'; script-src 'self'; connect-src 'self'; img-src 'self'; frame-src 'self'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'"

export const sessionFile = (cwd: string) => join(cwd, '.sketchover', 'session.json')

/** Reads where the open session of the project is. Null when there is none, or only the file of a crashed one. */
export async function openSession(cwd: string) {
  const text = await readFile(sessionFile(cwd), 'utf8').catch(() => null)
  if (!text) return null
  const { port, token } = JSON.parse(text)
  const base = `http://127.0.0.1:${port}/${token}/`
  const alive = await fetch(`${base}blank`).then((response) => response.ok, () => false)
  return alive ? base : null
}

export class PlanServer {
  base!: string
  private plan: Plan
  private cwd: string
  private server = createServer((request, response) => void this.handle(request, response))
  private token = randomBytes(32).toString('hex')
  private script!: string
  private viewers = new Set<ServerResponse>()
  private polls = new Set<ServerResponse>()
  /** The last message an agent has received. */
  private delivered = 0
  /** Changes are made one at a time. */
  private queue: Promise<unknown> = Promise.resolve()
  readonly ended: Promise<void>
  private end!: () => void

  constructor(plan: Plan, cwd: string) {
    this.plan = plan
    this.cwd = cwd
    this.ended = new Promise((resolve) => (this.end = resolve))
  }

  async start() {
    if (await openSession(this.cwd)) throw new Error('A plan is already open in this project. End it with "sketchover end".')
    this.script = await bundle(join(import.meta.dirname, 'page.ts'))
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
    const { port } = this.server.address() as AddressInfo
    this.base = `http://127.0.0.1:${port}/${this.token}/`
    await this.plan.start(this.base)
    await rm(sessionFile(this.cwd), { force: true })
    await writeFile(sessionFile(this.cwd), JSON.stringify({ port, token: this.token }), { mode: 0o600, flag: 'wx' })
  }

  async close() {
    await this.queue.catch(() => {})
    await rm(sessionFile(this.cwd), { force: true })
    for (const poll of this.polls) send(poll, 200, { messages: [], ended: true })
    for (const viewer of this.viewers) viewer.end()
    this.server.close()
    await this.plan.close()
  }

  private state(): PlanState {
    const working = this.plan.messages.some(({ id, answered }) => !answered && id <= this.delivered)
    return this.plan.state(this.polls.size ? 'waiting' : working ? 'working' : 'away')
  }

  private show(viewers: Iterable<ServerResponse> = this.viewers) {
    const data = `data: ${JSON.stringify(this.state())}\n\n`
    for (const viewer of viewers) viewer.write(data)
  }

  private async handle(request: IncomingMessage, response: ServerResponse) {
    const own = `127.0.0.1:${(this.server.address() as AddressInfo | null)?.port}`
    const { host, origin } = request.headers
    const url = new URL(request.url!, `http://${own}`)
    const [, token, ...rest] = url.pathname.split('/')
    if (host !== own || (origin !== undefined && origin !== `http://${own}`) || token !== this.token) return send(response, 403, { error: 'Refused' })
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Cache-Control', 'no-store')
    try {
      const path = decodeURIComponent(rest.join('/'))
      if (request.method === 'GET') await this.get(path, url, response)
      else if (request.method === 'POST') await this.post(path, JSON.parse(await bodyOf(request)), response)
      else send(response, 405, { error: 'Not allowed' })
    } catch (error) {
      send(response, 400, { error: (error as Error).message })
    }
  }

  private async get(path: string, url: URL, response: ServerResponse) {
    if (path === '') {
      response.setHeader('Content-Security-Policy', PAGE_POLICY)
      return sendFile(response, 'index.html', '<!DOCTYPE html><html lang="en"><meta charset="utf-8"><title>Plan</title><script src="page.js" defer></script></html>')
    }
    if (path === 'page.js') return sendFile(response, path, this.script)
    if (path === 'blank') return sendFile(response, 'index.html', '<!DOCTYPE html><title>Blank</title>')
    if (path === 'events') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      this.viewers.add(response)
      response.on('close', () => this.viewers.delete(response))
      return this.show([response])
    }
    if (path === 'poll') return this.poll(Number(url.searchParams.get('timeout')), response)
    response.setHeader('Content-Security-Policy', STEP_POLICY)
    const [, view, file] = /^(original|plan)\/(.+)$/.exec(path) ?? []
    const [, step, name] = /^steps\/([^/]+)\/(dom\.html|screenshot\.png)$/.exec(file ?? '') ?? []
    const html = view === 'plan' && step && this.plan.htmlOf(step)
    if (html && name) return sendFile(response, name, name === 'dom.html' ? html : await readFile(this.plan.screenshotOf(step)))
    const root = await realpath(this.plan.flowDir)
    const found = file && (await realpath(join(root, file)).catch(() => null))
    if (!found) return send(response, 404, { error: 'Not found' })
    if (!found.startsWith(root + sep)) return send(response, 403, { error: 'Refused' })
    sendFile(response, found, await readFile(found))
  }

  private async post(path: string, body: any, response: ServerResponse) {
    if (path === 'end') {
      send(response, 200, {})
      return this.end()
    }
    const action = {
      message: async () => {
        await this.plan.addMessage(String(body.text), body.annotations)
        for (const poll of this.polls) this.handOut(poll)
        return {}
      },
      reply: () => this.plan.reply(String(body.text), body.operations, this.delivered),
      rename: async () => (await this.plan.rename(String(body.name)), {}),
      renameStep: async () => (await this.plan.renameStep(String(body.step), String(body.title)), {}),
      removeStep: async () => {
        await this.plan.removeStep(String(body.step))
        for (const poll of this.polls) this.handOut(poll)
        return {}
      },
      // The page says which message it undoes; "sketchover undo" does not.
      undo: async () => {
        const result = await this.plan.undo(body.id === undefined ? 'agent' : 'user', body.id)
        if (this.plan.messages.some(({ answered }) => !answered)) for (const poll of this.polls) this.handOut(poll)
        return result
      },
      save: async () => ({ files: await this.plan.save(String(body.notes)) }),
      validate: () => this.plan.validate(),
    }[path]
    if (!action) return send(response, 404, { error: 'Not found' })
    const done = this.queue.then(action)
    this.queue = done.catch(() => {})
    const result = await done
    this.show()
    send(response, 200, result)
  }

  private poll(timeout: number, response: ServerResponse) {
    if (this.plan.messages.some(({ answered }) => !answered)) this.handOut(response)
    else {
      this.polls.add(response)
      const timer = setTimeout(() => send(response, 200, { messages: [] }), timeout * 1000)
      response.on('close', () => {
        clearTimeout(timer)
        this.polls.delete(response)
        this.show()
      })
    }
    this.show()
  }

  private handOut(poll: ServerResponse) {
    const messages = this.plan.messages.filter(({ answered }) => !answered)
    this.delivered = messages.at(-1)!.id
    send(poll, 200, {
      messages: messages.map(({ id, text, annotations }) => ({ id, text, annotations })),
      steps: this.plan.result.steps.map(({ step }) => this.plan.stepFiles(this.plan.steps.find((other) => other.step === step)!)),
    })
  }
}

export async function bodyOf(request: IncomingMessage) {
  const parts: Buffer[] = []
  for await (const part of request) parts.push(part)
  return Buffer.concat(parts).toString()
}

export function send(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))
}

function sendFile(response: ServerResponse, name: string, content: string | Buffer) {
  response.writeHead(200, { 'Content-Type': mimeOf(name) }).end(content)
}
