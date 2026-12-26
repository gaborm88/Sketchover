import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect } from '@playwright/test'
import { DEV_URL, measure } from './helpers.ts'
import { catalog, configText, readCatalogOf, test } from './design-helpers.ts'
import { FULL_SIZE, openPlan, recordCheckout, redesign, run, specOf } from './plan-helpers.ts'

const ROOT = join(import.meta.dirname, '..')
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd, stdio: 'ignore' })

test('C27 the packed package installs into an empty project and runs from there', async ({ storybook, viewer }) => {
  test.setTimeout(300_000)
  const dir = await mkdtemp(join(tmpdir(), 'sketchover-package-'))
  const npm = (cwd: string, ...args: string[]) => execFileSync('npm', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  const [packed] = JSON.parse(npm(ROOT, 'pack', '--json', '--pack-destination', dir))
  const files: string[] = packed.files.map(({ path }: { path: string }) => path)
  expect(files.filter((file) => !file.startsWith('dist/')).sort()).toEqual(['LICENSE', 'PRIVACY.md', 'README.md', 'package.json'])
  // The browser scripts are bundled from their sources at runtime.
  for (const file of ['cli/main.js', 'plan/page.ts', 'panel/inject.ts', 'capture/rebuild.ts', 'plan/operations.ts', 'catalog/page.ts', 'chrome-extension/manifest.json', 'chrome-extension/worker.js', 'chrome-extension/page.js', 'chrome-extension/bridge.js']) expect(files).toContain(`dist/${file}`)

  const project = join(dir, 'project')
  await mkdir(project)
  await writeFile(join(project, 'package.json'), '{ "name": "app", "private": true }\n')
  npm(project, 'install', '--no-audit', '--no-fund', '--prefer-offline', join(dir, packed.filename))
  const bin = join(project, 'node_modules/.bin/sketchover')
  expect((await run(project, [], { bin }).done).stderr).toContain('sketchover open [<url>]')

  // Recording needs a person at the browser, so the test drives the installed copy's recorder itself.
  const { Session } = await import(pathToFileURL(join(project, 'node_modules/sketchover/dist/cli/session.js')).href)
  const recorded = await recordCheckout(Session)
  await cp(join(recorded.project, '.sketchover'), join(project, '.sketchover'), { recursive: true })
  await recorded.remove()

  await cp(join(ROOT, 'examples/ui'), join(project, 'ui'), { recursive: true, filter: (file) => !/node_modules|storybook-static/.test(file) })
  // The design system's own dependencies, such as React's types.
  await symlink(join(ROOT, 'node_modules'), join(project, 'ui/node_modules'))
  await writeFile(join(project, 'sketchover.config.ts'), configText(storybook.url))
  await writeFile(join(project, '.gitignore'), 'node_modules\n.sketchover\n')
  git(project, 'init', '-q')
  git(project, 'add', '.')
  git(project, 'commit', '-q', '-m', 'App')
  const listed = await run(project, ['catalog'], { bin }).done
  expect(listed.stderr).toBe('')
  expect(JSON.parse(listed.stdout).storybook).toBe(`rendered from ${storybook.url}`)
  const found = await readCatalogOf(project)
  expect(found.components.map(({ name }) => name).sort()).toEqual(['Button', 'Stepper', 'TextField'])
  const variants = found.components.flatMap(({ variants }) => variants)
  expect(variants.filter(({ source }) => source === 'storybook').length).toBeGreaterThan(0)
  expect(variants.filter(({ source }) => source === 'recording').length).toBeGreaterThan(0)

  const context = await viewer.newContext({ viewport: FULL_SIZE })
  const plan = await openPlan(project, await context.newPage(), bin)
  await redesign(plan)
  const notes = join(project, 'notes.md')
  await writeFile(notes, '## Goal\n\nThree steps.\n')
  expect((await plan.dm('save', '--notes', notes)).code).toBe(0)
  const saved = await context.newPage()
  await saved.goto(pathToFileURL(join(plan.planDir, 'plan.html')).href)
  await expect(saved.locator('#step-05 .mark')).toHaveCount(2)
  await expect(saved.locator('#step-05')).toContainText('Put the details here')
  const spec = await specOf(plan.planDir)
  for (const name of ['RouteMap', 'DetailsForm', 'ProgressBar', 'Three steps.']) expect(spec).toContain(name)
  expect((await plan.dm('end')).code).toBe(0)
  await plan.stop()
  await context.close()
  await rm(dir, { recursive: true, force: true })
  measure(`${files.length} files packed; recorded, catalogued with Storybook, planned and saved from the installed copy`)
})

for (const type of [null, 'commonjs']) {
  const name = type ? `"type": "${type}"` : 'no "type"'
  test(`C28 the config loads in a project with ${name}`, async ({ project }) => {
    await writeFile(join(project.dir, 'package.json'), `${JSON.stringify(type ? { type } : {})}\n`)
    // TypeScript, which Node does not run in a CommonJS project.
    await writeFile(join(project.dir, 'sketchover.config.ts'), `const config: Record<string, unknown> = ${configText(null).replace('export default ', '')}export default config\n`)
    const printed = await catalog(project.dir)
    expect(printed.storybook).toBe('storybook.url is not set in sketchover.config.ts: built without Storybook')
    expect(printed.components).toHaveLength(3)
    measure(`${name}: read`)
  })
}

async function contentsOf(dir: string) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true })
  return Promise.all(entries.map(async (entry) => {
    const path = join(entry.parentPath, entry.name)
    return [path, entry.isFile() ? await readFile(path, 'utf8') : entry.isDirectory() ? 'folder' : 'other']
  }))
}

test('C29 without Chromium, the commands that need it change nothing and name the install command', async ({ project }) => {
  const browsers = await mkdtemp(join(tmpdir(), 'sketchover-browsers-'))
  const home = await mkdtemp(join(tmpdir(), 'sketchover-home-'))
  const { version } = JSON.parse(await readFile(join(ROOT, 'node_modules/playwright/package.json'), 'utf8'))
  const before = await contentsOf(project.dir)
  for (const args of [['open', `${DEV_URL}/`], ['listen'], ['plan', 'checkout'], ['catalog']]) {
    const { code, stderr } = await run(project.dir, args, { env: { PLAYWRIGHT_BROWSERS_PATH: browsers, HOME: home } }).done
    expect.soft(code, args[0]).toBe(1)
    expect.soft(stderr, args[0]).toContain(`npx playwright@${version} install chromium`)
  }
  expect(await contentsOf(project.dir)).toEqual(before)
  expect(await readdir(home)).toEqual([])
  expect(await readdir(browsers)).toEqual([])
  await rm(browsers, { recursive: true })
  await rm(home, { recursive: true })
  measure(`open, listen, plan and catalog name playwright@${version}`)
})
