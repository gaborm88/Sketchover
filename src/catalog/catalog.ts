import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { build } from 'esbuild'
import { type Browser, type Page } from 'playwright'
import { API, JsxEmit, ModuleKind, ModuleResolutionKind, ScriptTarget, SymbolFlags, TypeFlags, TypeFormatFlags } from 'typescript/sync'
import { mimeOf } from '../capture/assets.ts'
import { bundle } from '../capture/capture.ts'
import { type Config, dsOf } from '../cli/config.ts'
import { jsxOf } from '../plan/changes.ts'
import type { Rendered } from '../plan/types.ts'

export type Prop = { type: string; values?: unknown[]; required: boolean; default?: unknown; description?: string }
export type Variant = {
  name: string
  source: 'storybook' | 'recording'
  /** The story it was rendered from, with the story's args. A recorded variant has no args. */
  story?: string
  args?: Record<string, unknown>
  html: string
  css: string
  fonts: string
  block: boolean
}
export type Component = { name: string; import: string; props: Record<string, Prop>; variants: Variant[]; tokens: string[] }
export type Catalog = { key: string; package: string; storybook: string | null; tokens: Record<string, string>; components: Component[] }

type Copied = { html: string; css: string; fonts: string; block: boolean }
type FromStorybook = Record<string, { props: Record<string, Partial<Prop>>; variants: Variant[] }>

export const catalogFile = (cwd: string) => join(cwd, '.sketchover', 'catalog.json')

export async function readCatalog(cwd: string): Promise<Catalog | null> {
  const file = catalogFile(cwd)
  return existsSync(file) ? JSON.parse(await readFile(file, 'utf8')) : null
}

/** Components the package exports, with their props and the tokens their CSS uses. */
async function fromPackage(dir: string, entry: string, tokens: Record<string, string>) {
  const { name } = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
  const { metafile } = await build({
    entryPoints: [entry], absWorkingDir: dir, bundle: true, write: false, metafile: true, outdir: 'out', format: 'esm', packages: 'external', logLevel: 'silent',
  })
  const exported = Object.values(metafile.outputs).find((output) => output.entryPoint)!.exports
  /** Names of the tokens in the CSS a file imports, also through other files. */
  const tokensOf = async (file: string, seen = new Set<string>()): Promise<string[]> => {
    if (seen.has(file) || !metafile.inputs[file]) return []
    seen.add(file)
    const own = file.endsWith('.css') ? [...(await readFile(join(dir, file), 'utf8')).matchAll(/var\(\s*(--[\w-]+)/g)].map(([, token]) => token!) : []
    const imported = await Promise.all(metafile.inputs[file].imports.map(({ path }) => tokensOf(path, seen)))
    return [...new Set([...own, ...imported.flat()])].filter((token) => token in tokens)
  }
  const api = new API({ cwd: dir })
  try {
    const root = join(dir, entry)
    const program = api.createProgram([root], {
      jsx: JsxEmit.ReactJSX, module: ModuleKind.ESNext, moduleResolution: ModuleResolutionKind.Bundler, target: ScriptTarget.ES2022,
      allowImportingTsExtensions: true, noEmit: true, strict: true, skipLibCheck: true,
    })
    const { checker } = program.getProject()
    const components: Component[] = []
    for (const symbol of checker.getExportsOfModule(checker.getSymbolOfSourceFile(root)!)) {
      const real = symbol.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
      const [signature] = checker.getSignaturesOfType(checker.getTypeOfSymbol(real), 0)
      if (!exported.includes(symbol.name) || !/^[A-Z]/.test(symbol.name) || !signature) continue
      const [parameter] = signature.getParameters()
      const props: Record<string, Prop> = {}
      for (const prop of parameter ? checker.getPropertiesOfType(checker.getTypeOfSymbol(parameter)) : []) {
        const declared = checker.typeToString(checker.getTypeOfSymbol(prop), undefined, TypeFormatFlags.UseAliasDefinedOutsideCurrentScope)
        const type = checker.getNonNullableType(checker.getTypeOfSymbol(prop))
        const parts = type.flags & TypeFlags.Union ? (type as unknown as { getTypes(): { value?: unknown }[] }).getTypes() : [type as { value?: unknown }]
        const values = parts.map(({ value }) => value)
        const description = prop.getDocumentationComment(checker)
        props[prop.name] = {
          type: declared.replace(/ \| undefined$/, ''),
          ...(values.every((value) => ['string', 'number'].includes(typeof value)) && { values }),
          required: !(prop.flags & SymbolFlags.Optional),
          ...(description && { description }),
        }
      }
      const file = relative(dir, real.declarations[0]!.path)
      components.push({ name: symbol.name, import: name, props, variants: [], tokens: await tokensOf(file) })
    }
    return { name: name as string, components }
  } finally {
    api.close()
  }
}

/** Storybook writes defaults as source code. */
function valueOf(source: string) {
  if (/^(['"]).*\1$/s.test(source)) return source.slice(1, -1)
  try {
    return JSON.parse(source)
  } catch {
    return source
  }
}

/** Opens a story by itself, at the size a recording has. */
async function openStory(page: Page, url: string, story: string) {
  await page.goto(new URL(`iframe.html?id=${encodeURIComponent(story)}&viewMode=story`, url).href)
  await page.waitForFunction(() => ['completed', 'finished'].includes((window as any).__STORYBOOK_PREVIEW__?.currentRender?.phase))
  await page.evaluate(async () => {
    document.body.getBoundingClientRect()
    await document.fonts.ready
  })
}

/** A page that opens stories and copies them. */
export async function storyPage(browser: Browser) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await page.addInitScript(await bundle(join(import.meta.dirname, 'page.ts')))
  return page
}

const copyRoot = (page: Page) => page.evaluate(() => window.dmCopyVariant(document.querySelector('#storybook-root')!.firstElementChild!))

/** Defaults, doc comments and one variant for each story of the named components. */
async function fromStorybook(url: string, index: string, names: string[], browser: Browser): Promise<FromStorybook> {
  const stories = Object.values(JSON.parse(index).entries as Record<string, { id: string; name: string; type: string }>).filter(({ type }) => type === 'story')
  const found: FromStorybook = {}
  const page = await storyPage(browser)
  for (const id of new Set(stories.map((story) => story.id.split('--')[0]!))) {
    const docgen = await fetch(new URL(`services/core/docgen/${id}.json`, url)).then((response) => (response.ok ? response.json() : null))
    const meta = docgen?.components?.[id]?.reactComponentMeta
    if (!names.includes(meta?.exportName)) continue
    const props: FromStorybook[string]['props'] = {}
    for (const [name, { defaultValue, description }] of Object.entries(meta.props as Record<string, { defaultValue: { value: string } | null; description: string }>))
      props[name] = { ...(defaultValue && { default: valueOf(defaultValue.value) }), ...(description && { description }) }
    const variants: Variant[] = []
    for (const story of stories.filter((story) => story.id.startsWith(`${id}--`))) {
      await openStory(page, url, story.id)
      const args = await page.evaluate(() => (window as any).__STORYBOOK_PREVIEW__.currentRender.story.initialArgs)
      variants.push({ name: story.name, source: 'storybook', story: story.id, args, ...(await copyRoot(page)) })
    }
    found[meta.exportName] = { props, variants }
  }
  await page.close()
  return found
}

/** Renders a story with exactly these props, at a width, through Storybook's own channel. */
export async function renderStory(page: Page, url: string, story: string, props: Record<string, unknown>, width: number): Promise<Copied> {
  await openStory(page, url, story)
  const error = await page.evaluate(
    async ({ story, props, width }) => {
      ;(document.querySelector('#storybook-root') as HTMLElement).style.width = `${width}px`
      const preview = (window as any).__STORYBOOK_PREVIEW__
      const channel = (window as any).__STORYBOOK_ADDONS_CHANNEL__
      // Args the story has and the props do not go back to the component's defaults.
      const updatedArgs = { ...Object.fromEntries(Object.keys(preview.storyStoreValue.args.get(story)).map((name) => [name, undefined])), ...props }
      const done = new Promise<string | null>((resolve) => {
        channel.once('storyRendered', () => resolve(null))
        channel.once('storyErrored', ({ description }: { description: string }) => resolve(description))
        channel.once('storyThrewException', ({ message }: { message: string }) => resolve(message))
      })
      channel.emit('updateStoryArgs', { storyId: story, updatedArgs })
      const error = await done
      document.body.getBoundingClientRect()
      await document.fonts.ready
      return error
    },
    { story, props, width },
  )
  if (error) throw new Error(`Storybook could not render ${story} with these props: ${error}`)
  return copyRoot(page)
}

/** A variant for each outermost element of a catalog component in the recorded flows. */
async function fromRecordings(cwd: string, names: string[], browser: Browser) {
  const found: Record<string, Variant[]> = {}
  const flows = join(cwd, '.sketchover', 'flows')
  const page = await browser.newPage()
  await page.addInitScript(await bundle(join(import.meta.dirname, 'page.ts')))
  // Over http, so that a step may read its stylesheet. Nothing else is requested.
  const origin = 'http://recordings.invalid/'
  await page.route('**', async (route) => {
    const { href, pathname } = new URL(route.request().url())
    const file = join(flows, decodeURIComponent(pathname))
    const body = href.startsWith(origin) && file.startsWith(flows + sep) ? await readFile(file).catch(() => null) : null
    return body ? route.fulfill({ body, contentType: mimeOf(file) }) : route.abort()
  })
  for (const flow of existsSync(flows) ? (await readdir(flows)).sort() : []) {
    const flowDir = join(flows, flow)
    if (!existsSync(join(flowDir, 'flow.json'))) continue
    for (const { step } of JSON.parse(await readFile(join(flowDir, 'flow.json'), 'utf8')).steps) {
      const { viewport } = JSON.parse(await readFile(join(flowDir, 'steps', step, 'step.json'), 'utf8'))
      await page.setViewportSize(viewport)
      await page.goto(`${origin}${encodeURIComponent(flow)}/steps/${step}/dom.html`)
      await page.evaluate(async () => {
        document.body.getBoundingClientRect()
        await document.fonts.ready
      })
      for (const { component, ...copied } of await page.evaluate((names) => window.dmCopyComponents(names), names)) {
        const variant: Variant = { name: `${flow} step ${step}`, source: 'recording', ...(await withFiles(copied, flowDir)) }
        found[component] ??= []
        if (!found[component].some((other) => other.html === variant.html)) found[component].push(variant)
      }
    }
  }
  await page.close()
  return found
}

/** A recording's files, inside the copy, so that it can go into any plan. */
async function withFiles(copied: Copied, flowDir: string): Promise<Copied> {
  const files = /\.\.\/\.\.\/assets\/([\w-]+\.[\w-]+)/g
  const data = new Map<string, string>()
  for (const text of [copied.html, copied.css, copied.fonts])
    for (const [, file] of text.matchAll(files))
      if (!data.has(file!)) data.set(file!, `data:${mimeOf(file!)};base64,${(await readFile(join(flowDir, 'assets', file!))).toString('base64')}`)
  const inline = (text: string) => text.replace(files, (_all, file) => data.get(file)!)
  return { ...copied, html: inline(copied.html), css: inline(copied.css), fonts: inline(copied.fonts) }
}

/** Changes when a file of the package or the stories change. Writes nothing into the repository. */
function keyOf(dir: string, index: string | null) {
  const git = (...args: string[]) => {
    try {
      return execFileSync('git', args, { cwd: dir, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      throw new Error(`ds.package must be in a git repository: ${(error as { stderr?: string }).stderr?.trim() || (error as Error).message}`)
    }
  }
  const top = git('rev-parse', '--show-toplevel').trim()
  const path = relative(top, dir)
  let tree = ''
  try {
    tree = execFileSync('git', ['rev-parse', `HEAD:${path}`], { cwd: top, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  } catch {
    // No commit yet: every file counts as changed.
  }
  const status = git('-C', top, 'status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all', '--', path || '.')
  const changed = status.split('\0').filter(Boolean).map((entry) => entry.slice(3)).filter((file) => existsSync(join(top, file)))
  const contents = changed.length ? git('-C', top, 'hash-object', '--', ...changed) : ''
  const hash = (text: string) => createHash('sha256').update(text).digest('hex')
  return hash([tree, status, contents, index === null ? 'unreachable' : hash(index)].join('\n'))
}

function fromCache(cached: Catalog): FromStorybook {
  return Object.fromEntries(
    cached.components.map(({ name, props, variants }) => [
      name,
      {
        props: Object.fromEntries(Object.entries(props).map(([prop, { default: value, description }]) => [prop, { ...(value !== undefined && { default: value }), description }])),
        variants: variants.filter(({ source }) => source === 'storybook'),
      },
    ]),
  )
}

/** Writes .sketchover/catalog.json. Storybook is opened only when the package or its stories changed. */
export async function buildCatalog(cwd: string, config: Config, rebuild: boolean, launch: () => Promise<Browser>) {
  const ds = dsOf(config, 'sketchover catalog')
  const dir = join(cwd, ds.package)
  const tokens = Object.fromEntries(
    [...(await readFile(join(dir, ds.tokens), 'utf8')).matchAll(/(--[\w-]+)\s*:\s*([^;}]+)/g)].map(([, name, value]) => [name!, value!.trim()]),
  )
  const url = config.storybook?.url && new URL(config.storybook.url.replace(/\/?$/, '/')).href
  const index = url ? await fetch(new URL('index.json', url)).then((response) => (response.ok ? response.text() : null), () => null) : null
  const key = keyOf(dir, index)
  const cached = await readCatalog(cwd)
  const pkg = await fromPackage(dir, ds.entry, tokens)
  const names = pkg.components.map(({ name }) => name)
  const browser = await launch()
  try {
    let storybook: string
    let stories: FromStorybook = {}
    if (!url) storybook = 'storybook.url is not set in sketchover.config.ts: built without Storybook'
    else if (index === null) {
      if (cached) stories = fromCache(cached)
      const kept = Object.values(stories).flatMap(({ variants }) => variants).length
      storybook = cached ? `Storybook at ${url} is unreachable: kept ${kept} variants from the last catalog` : `Storybook at ${url} is unreachable: built without it`
    } else if (cached && cached.key === key && !rebuild) {
      stories = fromCache(cached)
      storybook = 'unchanged since the last catalog, not opened'
    } else {
      stories = await fromStorybook(url, index, names, browser)
      storybook = `rendered from ${url}`
    }
    const recorded = await fromRecordings(cwd, names, browser)
    const components = pkg.components.map((component) => {
      const story = stories[component.name]
      const props = Object.fromEntries(Object.entries(component.props).map(([name, prop]) => [name, { ...prop, ...story?.props[name] }]))
      return { ...component, props, variants: [...(story?.variants ?? []), ...(recorded[component.name] ?? [])] }
    })
    const catalog: Catalog = { key, package: pkg.name, storybook: url || null, tokens, components }
    const file = catalogFile(cwd)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(`${file}.new`, `${JSON.stringify(catalog, null, 2)}\n`)
    await rename(`${file}.new`, file)
    return {
      file,
      storybook,
      components: components.map(({ name, variants }) => `${name} (${variants.length} variants)`),
      tokens: Object.keys(tokens).length,
    }
  } finally {
    await browser.close()
  }
}

const sorted = (value: unknown) =>
  JSON.stringify(value, (_key, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v))

/** What is wrong with a value of a prop, or null. */
function problemOf(name: string, prop: Prop, value: unknown) {
  if (prop.values) return prop.values.includes(value) ? null : `must be one of ${prop.values.map((v) => JSON.stringify(v)).join(', ')}, not ${JSON.stringify(value)}`
  if (name === 'children') return typeof value === 'string' ? null : `must be text, not ${JSON.stringify(value)}`
  const types = prop.type.split(' | ')
  if (!types.every((type) => /^(string|number|boolean)(\[\])*$/.test(type))) return `cannot be set in a plan: its type is ${prop.type}`
  const fits = (type: string, value: unknown): boolean =>
    type.endsWith('[]') ? Array.isArray(value) && value.every((item) => fits(type.slice(0, -2), item)) : typeof value === type
  return types.some((type) => fits(type, value)) ? null : `must be ${prop.type}, not ${JSON.stringify(value)}`
}

/** The catalog's component, if the props fit it. */
export function checkProps(catalog: Catalog, name: unknown, props: unknown) {
  const component = catalog.components.find((other) => other.name === name)
  if (!component)
    throw new Error(`there is no component "${name}" in the catalog of ${catalog.package}; use "html" with the name of a new "component" instead`)
  if (!props || typeof props !== 'object' || Array.isArray(props)) throw new Error('"props" must be an object')
  for (const [prop, value] of Object.entries(props)) {
    if (!component.props[prop]) throw new Error(`${component.name} has no prop "${prop}"; its props are ${Object.keys(component.props).join(', ')}`)
    const problem = problemOf(prop, component.props[prop], value)
    if (problem) throw new Error(`the prop "${prop}" of ${component.name} ${problem}`)
  }
  const missing = Object.entries(component.props).find(([prop, { required }]) => required && !(prop in props))
  if (missing) throw new Error(`${component.name} needs the prop "${missing[0]}"`)
  return component
}

export function checkToken(catalog: Catalog, token: unknown, value: unknown) {
  if (typeof token !== 'string' || !(token in catalog.tokens)) throw new Error(`there is no token "${token}" in ${catalog.package}`)
  if (typeof value !== 'string' || !value.trim() || /[<>;{}!\\]/.test(value)) throw new Error('"value" must be a token, such as var(--name), or a CSS value')
  for (const [, used] of value.matchAll(/var\(\s*(--[\w-]+)/g)) if (!(used! in catalog.tokens)) throw new Error(`there is no token "${used}" in ${catalog.package}`)
}

/** A variant with exactly these props, a story rendered with them, or a box that names the component. */
export async function resolve(catalog: Catalog, name: unknown, props: Record<string, unknown>, width: number, storybookPage: () => Promise<Page>): Promise<Rendered> {
  const component = checkProps(catalog, name, props)
  const empty = !Object.keys(props).length
  const variant = component.variants.find(({ source, args }) => (source === 'recording' ? empty : sorted(args) === sorted(props)))
  if (variant) return { how: 'variant', import: component.import, html: variant.html, css: variant.css, fonts: variant.fonts, block: variant.block }
  const story = component.variants.find(({ source }) => source === 'storybook')
  if (story) {
    const url = catalog.storybook!
    const reachable = await fetch(new URL('index.json', url)).then((response) => response.ok, () => false)
    if (!reachable) throw new Error(`Storybook at ${url} is unreachable; it renders ${component.name} with props that no variant has`)
    return { how: 'story', import: component.import, ...(await renderStory(await storybookPage(), url, story.story!, props, width)) }
  }
  const label = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  const html = `<div data-dm-id="dm-variant-1" style="box-sizing:border-box;display:flex;flex-direction:column;gap:4px;padding:12px 16px;border:2px dashed #8a8f9c;border-radius:8px;background:#f6f7f9;color:#3d414d;font:14px/1.4 system-ui,sans-serif;text-align:left"><strong data-dm-id="dm-variant-2">${label(component.name)} from ${label(component.import)}</strong><code data-dm-id="dm-variant-3" style="font:13px/1.4 ui-monospace,monospace;white-space:pre-wrap">${label(jsxOf(component.name, props))}</code></div>`
  return { how: 'placeholder', import: component.import, html, css: '', fonts: '', block: true }
}
