import { execFileSync } from 'node:child_process'
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { extname, join, normalize, sep } from 'node:path'
import { expect, type Page } from '@playwright/test'
import { mimeOf } from '../src/capture/assets.ts'
import type { Catalog } from '../src/catalog/catalog.ts'
import { FULL_SIZE, type OpenPlan, openPlan, run, test as base } from './plan-helpers.ts'

const ROOT = join(import.meta.dirname, '..')
/** Built by the web server of the Playwright config. */
export const STORYBOOK_BUILD = join(ROOT, 'test-results/storybook')

/** A static Storybook build that counts the requests for it. It can stop and start again at its port. */
export async function serveStorybook(dir = STORYBOOK_BUILD) {
  const requests: string[] = []
  let server: Server
  let port = 0
  const listen = async () => {
    server = createServer(async (request, response) => {
      const path = decodeURIComponent(new URL(request.url!, 'http://localhost').pathname)
      requests.push(path)
      const file = normalize(join(dir, path.endsWith('/') ? `${path}index.html` : path))
      if (!file.startsWith(dir + sep)) return response.writeHead(403).end()
      const content = await readFile(file).catch(() => null)
      if (!content) return response.writeHead(404).end()
      response.writeHead(200, { 'Content-Type': mimeOf(extname(file) ? file : 'index.html') }).end(content)
    })
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
  }
  await listen()
  return {
    requests,
    get url() {
      return `http://127.0.0.1:${port}/`
    },
    stop: () => new Promise<void>((resolve) => (server.closeAllConnections(), server.close(() => resolve()))),
    start: listen,
  }
}

export type Storybook = Awaited<ReturnType<typeof serveStorybook>>

export const configText = (storybook: string | null, extra = '') => `export default {
  app: { url: 'http://localhost:5183' },
  ds: { package: 'ui', entry: 'src/index.ts', tokens: 'src/tokens.css' },
  ${storybook ? `storybook: { url: '${storybook}' },` : ''}
  ${extra}
}
`

/** A recorded checkout flow next to a copy of the design system in its own git repository. */
export async function designProject(recorded: string, storybook: Storybook | null) {
  const dir = await mkdtemp(join(tmpdir(), 'dm-ds-'))
  await cp(recorded, dir, { recursive: true })
  await cp(join(ROOT, 'examples/ui'), join(dir, 'ui'), { recursive: true, filter: (file) => !/node_modules|storybook-static/.test(file) })
  await symlink(join(ROOT, 'node_modules'), join(dir, 'node_modules'))
  await writeFile(join(dir, 'sketchover.config.ts'), configText(storybook?.url ?? null))
  await writeFile(join(dir, '.gitignore'), 'node_modules\n.sketchover\n')
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: dir, stdio: 'ignore' })
  git('init', '-q')
  git('add', '.')
  git('commit', '-q', '-m', 'Design system')
  return { dir, git, remove: () => rm(dir, { recursive: true, force: true }) }
}

export const readCatalogOf = async (dir: string): Promise<Catalog> => JSON.parse(await readFile(join(dir, '.sketchover/catalog.json'), 'utf8'))

/** Runs `sketchover catalog` and returns what it printed. */
export async function catalog(dir: string, ...args: string[]) {
  const { code, stdout, stderr } = await run(dir, ['catalog', ...args]).done
  expect(stderr).toBe('')
  expect(code).toBe(0)
  return JSON.parse(stdout) as { file: string; storybook: string; components: string[]; tokens: number }
}

/** A plan, open in a project with the design system and its catalog. */
export const test = base.extend<{ storybook: Storybook; project: Awaited<ReturnType<typeof designProject>>; designed: OpenPlan }>({
  storybook: async ({}, use) => {
    const storybook = await serveStorybook()
    await use(storybook)
    await storybook.stop()
  },
  project: async ({ recorded, storybook }, use) => {
    const project = await designProject(recorded, storybook)
    await use(project)
    await project.remove()
  },
  designed: async ({ project, viewer }, use) => {
    await catalog(project.dir)
    const context = await viewer.newContext({ viewport: FULL_SIZE })
    const plan = await openPlan(project.dir, await context.newPage())
    await use(plan)
    await plan.stop()
    await context.close()
    const sent = plan.foreign.filter((request) => request.failure()?.errorText !== 'csp').map((request) => request.url())
    expect(sent, 'requests outside the session').toEqual([])
  },
})

/** Opens a story with other args, at a width. */
export async function openStory(page: Page, url: string, story: string, args: Record<string, unknown>, width: number) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`${url}iframe.html?id=${story}&viewMode=story`)
  await page.waitForFunction(() => ['completed', 'finished'].includes((window as any).__STORYBOOK_PREVIEW__?.currentRender?.phase))
  await page.locator('#storybook-root').evaluate((el: HTMLElement, width) => (el.style.width = `${width}px`), width)
  await page.evaluate(
    ({ story, args }) =>
      new Promise<void>((resolve) => {
        const channel = (window as any).__STORYBOOK_ADDONS_CHANNEL__
        channel.once('storyRendered', () => resolve())
        channel.emit('updateStoryArgs', { storyId: story, updatedArgs: args })
      }),
    { story, args },
  )
  await page.evaluate(() => document.fonts.ready)
}
